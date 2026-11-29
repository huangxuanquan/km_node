// Vercel Serverless 入口：把整个 Express app 作为一个函数导出
// 所有请求通过 vercel.json 的 rewrites 转发到这里，req.url 保留原始路径
import app from '../src/app.js';

export default app;
