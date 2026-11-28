import type { APIRoute } from 'astro';
import { git } from './instances.mjs';
import { handleGitRequest } from './request.mjs';

export const prerender = false;

export const ALL: APIRoute = (context) => {
  if (!import.meta.env.DEV) return new Response(null, { status: 404 });
  return handleGitRequest(context.request, context.clientAddress, git);
};
