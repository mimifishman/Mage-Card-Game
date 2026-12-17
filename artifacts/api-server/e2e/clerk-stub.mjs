// Stand-in for @clerk/express and @clerk/backend in the local end-to-end
// server ONLY (see build-e2e-server.mjs). Never bundled into the real server.
// A request's user is the `x-test-user` header; a socket's is its
// `bearer-<name>` protocol. Names double as display names.
export function clerkMiddleware() {
  return (_req, _res, next) => next();
}
export function getAuth(req) {
  let id = req.headers["x-test-user"];
  // The app's web test build sends its test name as the bearer token.
  const auth = req.headers["authorization"];
  if (!id && typeof auth === "string" && auth.startsWith("Bearer ")) id = auth.slice(7);
  return { userId: typeof id === "string" && id && id !== "null" ? `test_${id}` : null };
}
export function createClerkClient() {
  return {
    users: {
      async getUser(id) {
        return { firstName: id.replace(/^test_/, ""), lastName: "", username: null, emailAddresses: [] };
      },
      async deleteUser() {},
    },
  };
}
export async function verifyToken(token) {
  return { sub: `test_${token}`, username: token };
}
