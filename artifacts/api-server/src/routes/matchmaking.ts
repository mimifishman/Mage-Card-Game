import { Router, type IRouter, type Request, type Response } from "express";
import { requireAuth } from "../middlewares/authMiddleware";
import { quickPlayQueue } from "../services/quickPlay";
import { openTablesView } from "../services/openTables";

/**
 * Quick Play (1v1 auto-match). The app joins, then opens `/ws?queue=quick` to
 * hear `quick_match_found`, and polls GET as a fallback. Every route answers
 * with the caller's status: idle, searching (with queuedAt) or matched.
 */
const router: IRouter = Router();
router.use(requireAuth);

router.get("/quick", async (req: Request, res: Response) => {
  try {
    res.json(await quickPlayQueue.status(req.user!.internalUserId));
  } catch (err) {
    req.log.error({ err }, "Failed to read Quick Play status");
    res.status(500).json({ error: "Failed to read Quick Play status" });
  }
});

router.post("/quick/join", async (req: Request, res: Response) => {
  try {
    res.json(await quickPlayQueue.join(req.user!.internalUserId));
  } catch (err) {
    req.log.error({ err }, "Failed to join Quick Play");
    res.status(500).json({ error: "Couldn't find a match right now. Please try again." });
  }
});

router.post("/quick/leave", async (req: Request, res: Response) => {
  try {
    res.json(await quickPlayQueue.leave(req.user!.internalUserId));
  } catch (err) {
    req.log.error({ err }, "Failed to leave Quick Play");
    res.status(500).json({ error: "Failed to leave Quick Play" });
  }
});

/** Open tables waiting for players (the Browse tables list). */
router.get("/open", async (req: Request, res: Response) => {
  try {
    res.json({ tables: await openTablesView() });
  } catch (err) {
    req.log.error({ err }, "Failed to list open tables");
    res.status(500).json({ error: "Failed to list open tables" });
  }
});

export default router;
