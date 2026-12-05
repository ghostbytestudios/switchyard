import { NextResponse } from 'next/server';
import { openApiDocument } from '@switchyard/api';
import { publicOrigin } from '@/lib/api-reference';

export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return NextResponse.json(openApiDocument(publicOrigin(req.headers, new URL(req.url).origin)), {
    headers: { 'cache-control': 'public, max-age=300' },
  });
}
