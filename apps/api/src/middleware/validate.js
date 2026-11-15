/** Parse req.body with a Zod schema. Zod strips unknown keys and rejects non-strings,
 *  which also blocks NoSQL operator injection like { "email": { "$ne": null } }. */
export const validate = (schema) => (req, _res, next) => {
  try {
    req.body = schema.parse(req.body);
    next();
  } catch (err) {
    next(err);
  }
};
