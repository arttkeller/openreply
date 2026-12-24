import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@/app/generated/prisma/client';
import { getBaseUrl } from '@/lib/env';
import { MetaApiError } from '@/lib/meta/client';
import { canManageWorkspace, getCurrentWorkspaceContext, type WorkspaceContext } from '@/lib/workspace-access';

export class ConnectionError extends Error {
  constructor(message: string, public status = 400, public code?: string) { super(message); }
}

type Handler = (context: WorkspaceContext, request: Request) => Promise<Response>;
type Provider = { name: string; explain: (error: MetaApiError) => { error: string; code?: string } };

const ZERNIO: Provider = {
  name: 'Zernio',
  explain: error => ({
    error: error.code === 401 ? 'The Zernio API key is invalid or expired.' : error.code === 403 ? 'Use an unrestricted, read-write Zernio key with access to this profile and Inbox.' : error.code === 402 ? 'This Zernio account needs Inbox access. Check your Zernio plan.' : error.message,
  }),
};

// Behind a proxy the server sees its own internal address in request.url, so the
// public address of this installation counts as the same origin too.
export function isForeignOrigin(request: Request) {
  const origin = request.headers.get('origin');
  return Boolean(origin) && ![request.url, getBaseUrl()].some(url => new URL(url).origin === origin);
}

export const withZernioManagement = (handler: Handler) => withConnectionManagement(ZERNIO, handler);

export function withConnectionManagement(provider: Provider, handler: Handler) {
  return async (request: Request) => {
    try {
      const context = await getCurrentWorkspaceContext();
      if (!context) throw new ConnectionError('Sign in to manage your connection.', 401);
      if (!canManageWorkspace(context.role)) throw new ConnectionError(`Only workspace owners and admins can manage the ${provider.name} connection.`, 403);
      if (request.method !== 'GET' && isForeignOrigin(request)) throw new ConnectionError('Invalid request origin.', 403);
      return await handler(context, request);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return NextResponse.json({ success: false, error: 'This connection was already added. Refresh and try again.' }, { status: 409 });
      if (error instanceof ConnectionError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: error.status });
      if (error instanceof z.ZodError) return NextResponse.json({ success: false, error: `Unexpected ${provider.name} response. Please retry or contact support.` }, { status: 502 });
      if (error instanceof MetaApiError) return NextResponse.json({ success: false, ...provider.explain(error) }, { status: 502 });
      return NextResponse.json({ success: false, error: `Could not configure ${provider.name}. Please retry.` }, { status: 502 });
    }
  };
}

export async function readBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T>> {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new ConnectionError('Send a JSON request body.');
  const input: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ConnectionError(parsed.error.issues.map(i => i.message).join('; '));
  return parsed.data;
}
