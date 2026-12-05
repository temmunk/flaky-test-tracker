import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@flaky/core", "@flaky/db"],
  experimental: { extensionAlias: { ".js": [".ts", ".tsx", ".js"] } },
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
