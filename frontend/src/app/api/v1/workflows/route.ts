import { listPublicWorkflows } from '@switchyard/api';
import { v1 } from '@/lib/v1';

export const dynamic = 'force-dynamic';

export const GET = v1(async (ctx) => ({ workflows: await listPublicWorkflows(ctx) }));
