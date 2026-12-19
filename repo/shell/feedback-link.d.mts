export const FEEDBACK_PAGE: string;
export const FEEDBACK_KINDS: readonly ['bug', 'idea', 'other'];
export const FEEDBACK_WORDS: Readonly<Record<'title' | 'report' | 'bug' | 'idea' | 'other' | 'ask' | 'hint' | 'help' | 'empty' | 'long' | 'note', string>>;
export function feedbackProblem(message: unknown): string;
export function feedbackUrl(report: {kind?: string; message: string; version?: string; source: string; id?: string}): string;
