/**
 * Express 4 不会自动捕获 async 路由处理器里抛出的异常：
 * 一个 rejected promise 会变成 unhandledRejection，Node 18+ 默认直接退出进程。
 * 这里给指定 router 的 get/post/put/patch/delete 统一包一层 catch -> next(err)，
 * 让 app.js 里的 error middleware 能正常返回 4xx/5xx 而不是把服务打挂。
 */
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all'];

export function wrapAsyncHandlers(router) {
  for (const method of METHODS) {
    const original = router[method].bind(router);
    router[method] = (path, ...handlers) =>
      original(
        path,
        ...handlers.map((handler) => {
          if (typeof handler !== 'function') return handler;
          if (handler.length >= 4) return handler; // 已是错误中间件，不包
          const wrapped = (req, res, next) => {
            try {
              const result = handler(req, res, next);
              if (result && typeof result.then === 'function') {
                result.catch(next);
              }
            } catch (error) {
              next(error);
            }
          };
          Object.defineProperty(wrapped, 'name', { value: handler.name || 'wrapped' });
          return wrapped;
        })
      );
  }
  return router;
}

export default wrapAsyncHandlers;
