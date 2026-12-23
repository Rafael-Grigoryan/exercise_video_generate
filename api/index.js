// Single Vercel Function serving every /api/* route (see api/_lib/router.js).
import { dispatch } from './_lib/router.js';
import './_lib/routes/index.js';

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;
