// Stand-in for @clerk/express and @clerk/backend in the local end-to-end
// server ONLY (see build-e2e-server.mjs). Never bundled into the real server.
// A request's user is the `x-test-user` header; a socket's is its
// `bearer-<name>` protocol. Names double as display names.
export function clerkMiddleware() {
  return (_req, _res, next) => next();
}
export function getAuth(req) {
  const id = req.headers["x-test-user"];
  return { userId: typeof id === "string" && id ? `test_${id}` : null };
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
