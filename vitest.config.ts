import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 当前 Node 22 环境下默认 forks 池在 teardown 阶段触发 tinypool 栈溢出，
    // threads 池稳定；测试均为纯逻辑，无需进程隔离。
    pool: 'threads',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    reporters: ['default'],
  },
});
