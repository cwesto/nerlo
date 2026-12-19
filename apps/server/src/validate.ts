import { z } from 'zod';
import { bad } from './errors.ts';

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    const path = issue.path.join('.');
    throw bad(path ? `${path}: ${issue.message}` : issue.message);
  }
  return r.data;
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const username = z.string().trim().min(2).max(32).regex(/^[a-zA-Z0-9_.-]+$/, 'Use letters, numbers, dots, dashes or underscores');
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export { z };
