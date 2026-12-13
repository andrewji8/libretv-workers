import type { NextConfig } from 'next';
import fs from 'node:fs';
import path from 'node:path';

/** 版本号以 package.json 为单一来源，构建时注入 process.env.APP_VERSION（/api/status 使用） */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const isWorkersBuild = process.env.WORKERS_BUILD === '1';

const nextConfig: NextConfig = {
  // Docker 镜像构建用 standalone；Workers 构建用 @cloudflare/next-on-workers 的适配器
  output: process.env.DOCKER_BUILD === '1' ? 'standalone' : undefined,
  reactStrictMode: true,
  env: { APP_VERSION: readAppVersion() },
  // 采集站/豆瓣等上游地址在运行时由用户配置，构建期无法枚举，关闭图片优化改用 <img>
  images: { unoptimized: true },
  // Cloudflare Workers 构建：edge runtime 路由 + Workers 绑定注入
  ...(isWorkersBuild
    ? {
        // @cloudflare/next-on-workers 要求 turbopack 无关；保持默认 webpack
        // 部署目标通过 build 脚本的 --distDir 指定
      }
    : {}),
  distDir: isWorkersBuild ? '.next' : '.next',
};

export default nextConfig;

import('@opennextjs/cloudflare').then(m => m.initOpenNextCloudflareForDev());
