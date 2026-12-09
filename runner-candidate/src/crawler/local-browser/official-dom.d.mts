export function officialDomProxyArgs(sourceId: string, env?: Readonly<Record<string, string | undefined>>): string[];
export function captureLocalOfficialDom(sourceId: string, runStartedAt?: string, signal?: AbortSignal): Promise<{ lists?: string[]; details?: string[]; dom?: any; applications?: any }>;
