import { withMatchLock } from "../lib/matchLock";

/**
 * Stranger rematch (Phase 1c). After a public match (Quick Play or an open
 * table) every remaining player must accept a rematch within the window
 * (15 s); the first press starts the window. When all have accepted the new
 * match starts at once, with no waiting room. If anyone declines or time runs
 * out, nobody gets a rematch and everyone goes back to the lobby.
 *
 * Friend and vs-AI matches keep the old flow (services/rematch.ts).
 * In memory only, like the Quick Play queue: the server is one process.
 */
export const DEFAULT_REMATCH_WINDOW_MS = 15_000;

export function rematchWindowMs(): number {
  const raw = Number(process.env["REMATCH_WINDOW_MS"]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_REMATCH_WINDOW_MS;
}

export type OfferStatus = "pending" | "accepted" | "declined" | "expired";

export interface RematchOfferView {
  status: OfferStatus;
  /** Everyone who has to accept. */
  playerIds: string[];
  acceptedUserIds: string[];
  declinedUserId?: string;
  /** Time left to accept (0 once settled). */
  remainingMs: number;
  windowMs: number;
  /** The new match, once everyone accepted. */
  newMatchId?: string;
}

interface Offer {
  oldMatchId: string;
  playerIds: string[];
  accepted: Set<string>;
  status: OfferStatus;
  declinedUserId?: string;
  expiresAt: number;
  windowMs: number;
  newMatchId?: string;
  timer?: ReturnType<typeof setTimeout>;
}

export interface RematchOfferDeps {
  /** Creates and starts the new match with these players; returns its id. */
  createAndStart(oldMatchId: string, playerIds: string[]): Promise<string>;
  /** Tells everyone in the old match's room. */
  broadcast(oldMatchId: string, payload: Record<string, unknown>): void;
  windowMs(): number;
  now?: () => number;
}

export type AcceptResult =
  | { ok: true; offer: RematchOfferView }
  | { ok: false; error: string; offer?: RematchOfferView };

/** Settled offers are kept a while so late presses get a clear answer. */
const SETTLED_TTL_MS = 10 * 60_000;

export class RematchOffers {
  private offers = new Map<string, Offer>();

  constructor(private deps: RematchOfferDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  view(oldMatchId: string): RematchOfferView | null {
    const offer = this.offers.get(oldMatchId);
    return offer ? this.toView(offer) : null;
  }

  private toView(offer: Offer): RematchOfferView {
    return {
      status: offer.status,
      playerIds: offer.playerIds,
      acceptedUserIds: [...offer.accepted],
      ...(offer.declinedUserId ? { declinedUserId: offer.declinedUserId } : {}),
      remainingMs: offer.status === "pending" ? Math.max(0, offer.expiresAt - this.now()) : 0,
      windowMs: offer.windowMs,
      ...(offer.newMatchId ? { newMatchId: offer.newMatchId } : {}),
    };
  }

  /**
   * The caller accepts (the first press makes the offer). `playerIds` is who
   * must accept; it is only used when the offer is created.
   */
  accept(oldMatchId: string, userId: string, playerIds: string[]): Promise<AcceptResult> {
    return withMatchLock(`rematch-offer:${oldMatchId}`, async () => {
      let offer = this.offers.get(oldMatchId);
      if (!offer) {
        if (!playerIds.includes(userId) || playerIds.length < 2) {
          return { ok: false, error: "A rematch needs at least two players from this match" };
        }
        const windowMs = this.deps.windowMs();
        offer = {
          oldMatchId,
          playerIds: [...playerIds],
          accepted: new Set(),
          status: "pending",
          expiresAt: this.now() + windowMs,
          windowMs,
        };
        this.offers.set(oldMatchId, offer);
        const created = offer;
        offer.timer = setTimeout(() => void this.expire(created), windowMs);
        offer.timer.unref?.();
      }

      if (offer.status === "accepted") return { ok: true, offer: this.toView(offer) };
      if (offer.status !== "pending") {
        return {
          ok: false,
          error: offer.status === "declined" ? "The rematch was declined" : "The rematch offer ran out",
          offer: this.toView(offer),
        };
      }
      if (!offer.playerIds.includes(userId)) {
        return { ok: false, error: "You are not part of this rematch", offer: this.toView(offer) };
      }

      offer.accepted.add(userId);

      if (offer.playerIds.every((id) => offer!.accepted.has(id))) {
        if (offer.timer) clearTimeout(offer.timer);
        try {
          offer.newMatchId = await this.deps.createAndStart(oldMatchId, offer.playerIds);
        } catch (err) {
          offer.accepted.delete(userId);
          // Still pending: let the window run so the others aren't stranded.
          const remaining = Math.max(0, offer.expiresAt - this.now());
          const pendingOffer = offer;
          offer.timer = setTimeout(() => void this.expire(pendingOffer), remaining);
          offer.timer.unref?.();
          throw err;
        }
        offer.status = "accepted";
        this.scheduleForget(offer);
        this.deps.broadcast(oldMatchId, {
          type: "rematch",
          matchId: offer.newMatchId,
          started: true,
          offer: this.toView(offer),
        });
        return { ok: true, offer: this.toView(offer) };
      }

      this.deps.broadcast(oldMatchId, { type: "rematch_offer", fromUserId: userId, offer: this.toView(offer) });
      return { ok: true, offer: this.toView(offer) };
    });
  }

  /** The caller says no (or left the results screen): nobody gets a rematch. */
  decline(oldMatchId: string, userId: string, playerIds: string[]): Promise<RematchOfferView | null> {
    return withMatchLock(`rematch-offer:${oldMatchId}`, async () => {
      let offer = this.offers.get(oldMatchId);
      if (!offer) {
        if (!playerIds.includes(userId)) return null;
        // Nobody asked yet: remember the no so a later press is refused.
        offer = {
          oldMatchId,
          playerIds: [...playerIds],
          accepted: new Set(),
          status: "declined",
          declinedUserId: userId,
          expiresAt: this.now(),
          windowMs: this.deps.windowMs(),
        };
        this.offers.set(oldMatchId, offer);
        this.scheduleForget(offer);
        return this.toView(offer);
      }
      if (offer.status !== "pending" || !offer.playerIds.includes(userId)) return this.toView(offer);
      if (offer.timer) clearTimeout(offer.timer);
      offer.status = "declined";
      offer.declinedUserId = userId;
      this.scheduleForget(offer);
      this.deps.broadcast(oldMatchId, { type: "rematch_declined", userId, offer: this.toView(offer) });
      return this.toView(offer);
    });
  }

  private async expire(offer: Offer): Promise<void> {
    await withMatchLock(`rematch-offer:${offer.oldMatchId}`, async () => {
      if (offer.status !== "pending") return;
      offer.status = "expired";
      this.scheduleForget(offer);
      this.deps.broadcast(offer.oldMatchId, { type: "rematch_expired", offer: this.toView(offer) });
    });
  }

  private scheduleForget(offer: Offer): void {
    const t = setTimeout(() => {
      if (this.offers.get(offer.oldMatchId) === offer) this.offers.delete(offer.oldMatchId);
    }, SETTLED_TTL_MS);
    t.unref?.();
  }

  /** Test helper. */
  clear(): void {
    for (const offer of this.offers.values()) if (offer.timer) clearTimeout(offer.timer);
    this.offers.clear();
  }
}
