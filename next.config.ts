import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // The sites that install it check its hash, and for that the browser needs this.
  headers: async () => [
    { source: "/visit.js", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] },
  ],
  reactCompiler: true,
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
