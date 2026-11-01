import { Router } from 'express';
import * as c from '../controllers/auth.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.js';
import { loginBody, registerBody } from '../lib/schemas.js';

const r = Router();
r.post('/register', validate({ body: registerBody }), c.register);
r.post('/login', validate({ body: loginBody }), c.login);
r.post('/refresh', c.refresh);
r.post('/logout', c.logout);
r.post('/logout-all', authenticate, c.logoutEverywhere);
r.get('/me', authenticate, c.me);
export default r;
