const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// Local web test build only: swap Clerk for a stub so test scripts can sign
// in as any name (see e2e/README.md). Never set for real builds.
if (process.env.E2E_CLERK_STUB === "1") {
  const stub = path.resolve(__dirname, "e2e/clerk-expo-stub.tsx");
  const resolveRequest = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (moduleName === "@clerk/clerk-expo") return { type: "sourceFile", filePath: stub };
    return resolveRequest
      ? resolveRequest(context, moduleName, platform)
      : context.resolveRequest(context, moduleName, platform);
  };
}

module.exports = config;
