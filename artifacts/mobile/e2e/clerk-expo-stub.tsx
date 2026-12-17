// Stand-in for @clerk/clerk-expo in the local web test build ONLY (see
// metro.config.js, E2E_CLERK_STUB=1). The signed-in "user" is the `u` query
// parameter of the page URL; its name is also the bearer token, which the
// API server's e2e build accepts (artifacts/api-server/e2e/clerk-stub.mjs).
import React, { type ReactNode } from "react";

function testUser(): string | null {
  if (typeof window === "undefined") return null;
  const fromUrl = new URLSearchParams(window.location.search).get("u");
  if (fromUrl) window.sessionStorage.setItem("e2e-user", fromUrl);
  return fromUrl ?? window.sessionStorage.getItem("e2e-user");
}

export function ClerkProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useAuth() {
  const user = testUser();
  return {
    isLoaded: true,
    isSignedIn: !!user,
    userId: user,
    getToken: async () => user,
    signOut: async () => {
      window.sessionStorage.removeItem("e2e-user");
    },
  };
}

const notAvailable = async () => {
  throw new Error("Sign-in is stubbed in the e2e web build");
};
export function useOAuth() {
  return { startOAuthFlow: notAvailable };
}
export function useSignIn() {
  return { isLoaded: true, signIn: null, setActive: notAvailable };
}
export function useSignUp() {
  return { isLoaded: true, signUp: null, setActive: notAvailable };
}
export function useUser() {
  return { isLoaded: true, isSignedIn: !!testUser(), user: null };
}
