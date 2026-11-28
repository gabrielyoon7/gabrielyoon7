import type { APIRoute } from 'astro';
import { store } from './instances.mjs';
import { handleEditorRequest } from './request.mjs';

export const prerender = false;

export const ALL: APIRoute = (context) => {
  if (!import.meta.env.DEV) return new Response(null, { status: 404 });
  return handleEditorRequest(context.request, context.clientAddress, store);
};
