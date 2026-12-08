/** @type {import('next').NextConfig} */
// NEXT_OUTPUT=standalone builds a self-contained server (the preview on the office server PC). Vercel never sets it.
const nextConfig = { experimental: { serverActions: { bodySizeLimit: '2mb' } }, ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' } : {}) };
export default nextConfig;
