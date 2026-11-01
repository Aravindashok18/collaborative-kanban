import { badRequest } from '../lib/errors.js';

/** validate({ body, query, params }) -> parsed values on req.valid.{body,query,params} */
export const validate = (schemas) => (req, _res, next) => {
  req.valid = req.valid ?? {};
  for (const part of ['params', 'query', 'body']) {
    const schema = schemas[part];
    if (!schema) continue;
    const result = schema.safeParse(req[part] ?? {});
    if (!result.success) {
      const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      const first = issues[0];
      return next(
        badRequest(`${first.path ? `${first.path}: ` : ''}${first.message}`, 'VALIDATION_ERROR', { issues }),
      );
    }
    req.valid[part] = result.data;
  }
  next();
};
