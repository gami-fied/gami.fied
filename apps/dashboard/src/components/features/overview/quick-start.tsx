'use client';

import { usePublicApiUrl } from '@/hooks/use-public-api-url';
import { apiFetch } from '@/lib/api-client';
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Radio } from '@/components/ui/checkbox';
import { Tabs, type TabItem } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { PROJECT_TEMPLATES, ProjectTemplate } from '@/lib/project-templates';

const TEST_USER = 'quick_start_user';
const POLL_ATTEMPTS = 15;
const POLL_DELAY_MS = 2000;

type SnippetLang = 'typescript' | 'curl' | 'nodejs' | 'python' | 'nextjs';
type ScopePresetId = 'events' | 'starter';

interface ScopePreset {
  id: ScopePresetId;
  label: string;
  scopes: string[];
  description: string;
}

const SCOPE_PRESETS: ScopePreset[] = [
  {
    id: 'events',
    label: 'Events only (events:write)',
    scopes: ['events:write'],
    description: 'Safest default when your backend only ingests events via POST /v1/events.',
  },
  {
    id: 'starter',
    label: 'Starter full-stack (events:write, levels:read, users:write)',
    scopes: ['events:write', 'levels:read', 'users:write'],
    description:
      'Needed for the README & Next.js/React quickstart to send events, read player level progress, and mint end-user tokens.',
  },
];

const SNIPPET_TABS: TabItem<SnippetLang>[] = [
  { id: 'typescript', label: 'TypeScript SDK' },
  { id: 'curl', label: 'cURL' },
  { id: 'nodejs', label: 'Node.js' },
  { id: 'python', label: 'Python' },
  { id: 'nextjs', label: 'Next.js / React' },
];

class RequestError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

async function post(url: string, body: object): Promise<Response> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new RequestError(data.message || 'Request failed', res.status);
  }
  return res;
}

function isAlreadyExistsError(err: unknown): boolean {
  return (
    err instanceof RequestError &&
    (err.status === 409 || (err.status === 400 && /already exists/i.test(err.message)))
  );
}

async function fetchCollection<T>(url: string): Promise<T[]> {
  const res = await apiFetch(url).catch(() => null);
  if (!res?.ok) return [];
  const body = (await res.json().catch(() => null)) as { data?: T[] } | T[] | null;
  if (Array.isArray(body)) return body;
  return Array.isArray(body?.data) ? body.data : [];
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand on non-HTTPS origins where navigator.clipboard is unavailable.
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function buildSnippets(
  template: ProjectTemplate,
  apiUrl: string,
  apiKey: string | null
): Record<SnippetLang, string> {
  const key = apiKey ?? 'YOUR_API_KEY';
  const payloadJson = JSON.stringify(template.samplePayload);
  const pythonPayload = payloadJson
    .replace(/\btrue\b/g, 'True')
    .replace(/\bfalse\b/g, 'False')
    .replace(/\bnull\b/g, 'None');

  return {
    typescript: `// npm install @gami.fied/sdk
import { Gami } from '@gami.fied/sdk';

const gami = new Gami({
  apiKey: '${key}',
  baseUrl: '${apiUrl}',
});

await gami.events.track({
  userId: 'user_123',
  type: '${template.event}',
  properties: ${payloadJson},
});`,
    curl: `curl -X POST ${apiUrl}/v1/events \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${key}" \\
  -d '${JSON.stringify({ event: template.event, user_id: 'user_123', payload: template.samplePayload })}'`,
    nodejs: `const response = await fetch('${apiUrl}/v1/events', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-api-key': '${key}',
  },
  body: JSON.stringify({
    event: '${template.event}',
    user_id: 'user_123',
    payload: ${payloadJson},
  }),
});

const data = await response.json();`,
    python: `import requests

response = requests.post(
    "${apiUrl}/v1/events",
    headers={"x-api-key": "${key}"},
    json={
        "event": "${template.event}",
        "user_id": "user_123",
        "payload": ${pythonPayload},
    },
    timeout=10,
)
response.raise_for_status()`,
    nextjs: `// Server (Route Handler / Server Action — keep GAMI_API_KEY private; requires users:write + levels:read)
import { Gami } from '@gami.fied/sdk';

const gami = new Gami({
  apiKey: process.env.GAMI_API_KEY ?? '${key}',
  baseUrl: '${apiUrl}',
});

const { token } = await gami.endUserTokens.create({ userId: 'user_123' });

// Client component (npm install @gami.fied/react)
import { GamiProvider, LevelProgress, BadgeGrid } from '@gami.fied/react';
import '@gami.fied/react/styles.css';

export function PlayerProgress({ endUserToken }: { endUserToken: string }) {
  return (
    <GamiProvider endUserToken={endUserToken} baseUrl="${apiUrl}">
      <LevelProgress />
      <BadgeGrid />
    </GamiProvider>
  );
}`,
  };
}

/**
 * `onChange` runs after the quick start creates something (the rule, badge and key, or a test
 * event), so the page can refresh its setup list and numbers.
 */
export function QuickStart({ projectId, onChange, onDone }: { projectId: string; onChange: () => void; onDone: () => void }) {
  const toast = useToast();
  const [template, setTemplate] = useState<ProjectTemplate | null>(null);
  const [scopePreset, setScopePreset] = useState<ScopePresetId>('events');
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [snippetLang, setSnippetLang] = useState<SnippetLang>('typescript');
  const [copiedTarget, setCopiedTarget] = useState<'key' | 'snippet' | null>(null);
  const [busy, setBusy] = useState(false);
  const [xp, setXp] = useState<number | null>(null);
  const [waitedTooLong, setWaitedTooLong] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apiUrl = usePublicApiUrl();
  const base = `/api/projects/${projectId}`;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = async (target: 'key' | 'snippet', text: string) => {
    const ok = await copyToClipboard(text);
    if (!ok) {
      toast.error('Copy failed', 'Clipboard requires HTTPS; select and copy the text manually.');
      return;
    }
    setCopiedTarget(target);
    toast.success(target === 'key' ? 'API key copied' : 'Snippet copied');
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedTarget(null), 2000);
  };

  const applyTemplate = async (choice: ProjectTemplate) => {
    setBusy(true);
    try {
      // Check existing items first and ignore conflict/already-exists responses so retries after
      // a partial failure stay idempotent.
      const existingAchievements = await fetchCollection<{ key?: string }>(`${base}/achievements`);
      if (!existingAchievements.some((item) => item.key === choice.achievement.key)) {
        try {
          await post(`${base}/achievements`, choice.achievement);
        } catch (err) {
          if (!isAlreadyExistsError(err)) throw err;
        }
      }

      const ruleName = `${choice.name} reward`;
      const existingRules = await fetchCollection<{ name?: string; trigger?: string }>(`${base}/rules`);
      if (!existingRules.some((item) => item.name === ruleName && item.trigger === choice.event)) {
        try {
          await post(`${base}/rules`, {
            name: ruleName,
            trigger: choice.event,
            actions: [
              { type: 'award_xp', params: { amount: choice.xp } },
              { type: 'award_achievement', params: { achievementKey: choice.achievement.key } },
            ],
          });
        } catch (err) {
          if (!isAlreadyExistsError(err)) throw err;
        }
      }

      if (!apiKey) {
        const preset = SCOPE_PRESETS.find((item) => item.id === scopePreset) ?? SCOPE_PRESETS[0]!;
        const keyRes = await post(`${base}/api-keys`, {
          name: 'Quick start',
          scopes: preset.scopes,
        });
        const data = await keyRes.json();
        setApiKey(data.rawSecret ?? data.key ?? null);
      }

      setTemplate(choice);
      onChange();
    } catch (err: unknown) {
      toast.error('Could not set up the project', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const readXp = async (): Promise<number | null> => {
    const res = await apiFetch(`${base}/users/${TEST_USER}/xp`).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json()).totalXp ?? null;
  };

  const sendTestEvent = async () => {
    if (!template) return;
    setBusy(true);
    setWaitedTooLong(false);
    try {
      const before = (await readXp()) ?? 0;
      await post(`${base}/events/test`, {
        event: template.event,
        user_id: TEST_USER,
        payload: template.samplePayload,
      });

      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_DELAY_MS));
        const current = await readXp();
        if (current !== null && current > before) {
          setXp(current);
          return;
        }
      }
      setWaitedTooLong(true);
    } catch (err: unknown) {
      toast.error('Could not send the event', (err as Error).message);
    } finally {
      setBusy(false);
      onChange();
    }
  };

  const activePreset = SCOPE_PRESETS.find((item) => item.id === scopePreset) ?? SCOPE_PRESETS[0]!;
  const snippets = template ? buildSnippets(template, apiUrl, apiKey) : null;
  const activeSnippet = snippets ? snippets[snippetLang] : '';

  return (
    <Card>
      <CardHeader>
        <CardTitle>Quick start</CardTitle>
        <CardDescription>Go from nothing to a user earning XP in about a minute.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!template && (
          <>
            <fieldset className="space-y-2.5" disabled={busy}>
              <legend className="text-sm text-zinc-300">1. Choose API key permissions</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {SCOPE_PRESETS.map((preset) => (
                  <div
                    key={preset.id}
                    className={`border p-3 transition-colors ${
                      scopePreset === preset.id
                        ? 'border-brand-500 bg-zinc-900/70'
                        : 'border-zinc-800 bg-zinc-950/40'
                    }`}
                  >
                    <Radio
                      name="quick-start-scope-preset"
                      value={preset.id}
                      checked={scopePreset === preset.id}
                      onChange={() => setScopePreset(preset.id)}
                      label={<span className="font-semibold text-zinc-100">{preset.label}</span>}
                      description={preset.description}
                    />
                  </div>
                ))}
              </div>
            </fieldset>

            <div className="space-y-2.5">
              <p className="text-sm text-zinc-300">2. Pick a starting point for your first rule.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {PROJECT_TEMPLATES.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    disabled={busy}
                    onClick={() => applyTemplate(choice)}
                    className="border border-zinc-800 p-4 text-left hover:border-brand-500 disabled:opacity-50"
                  >
                    <span className="block text-sm font-semibold text-zinc-100">{choice.name}</span>
                    <span className="block text-xs text-zinc-400 mt-1">{choice.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {template && (
          <>
            <p className="text-sm text-zinc-300">
              2. Your <strong>{template.event}</strong> rule awards {template.xp} XP and the{' '}
              {template.achievement.name} badge. Copy your API key (shown only once) and send an
              event from your app.
            </p>

            {apiKey && (
              <div className="border border-zinc-800 bg-zinc-950 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-zinc-300">
                    <KeyRound className="h-3.5 w-3.5 text-brand-400" />
                    <span className="font-semibold text-zinc-100">One-time API key</span>
                    <span className="text-zinc-400">({activePreset.scopes.join(', ')})</span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopy('key', apiKey)}
                  >
                    {copiedTarget === 'key' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-success-400 mr-1" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 mr-1" />
                        Copy API key
                      </>
                    )}
                  </Button>
                </div>
                <code className="block overflow-x-auto font-mono text-xs text-zinc-200 select-all">
                  {apiKey}
                </code>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800">
                <Tabs
                  label="Quick start code snippets"
                  items={SNIPPET_TABS}
                  value={snippetLang}
                  onChange={setSnippetLang}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mb-1"
                  onClick={() => void handleCopy('snippet', activeSnippet)}
                >
                  {copiedTarget === 'snippet' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success-400 mr-1" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 mr-1" />
                      Copy snippet
                    </>
                  )}
                </Button>
              </div>
              <pre
                tabIndex={0}
                className="overflow-x-auto bg-zinc-950 border border-zinc-800 p-3 text-xs text-zinc-200"
              >
                <code>{activeSnippet}</code>
              </pre>
            </div>

            <p className="text-sm text-zinc-300">3. Send a test event and watch it work.</p>
            <Button onClick={sendTestEvent} isLoading={busy}>
              Send test event
            </Button>

            {xp !== null && (
              <p role="status" className="text-sm text-success-300">
                It worked: <strong>{TEST_USER}</strong> now has {xp} XP.
              </p>
            )}
            {waitedTooLong && (
              <p role="alert" className="text-sm text-warning-300">
                No XP after 30 seconds. Check that the worker is running on{' '}
                <Link href="/dashboard/system" className="underline hover:text-warning-200">
                  Delivery Health
                </Link>
                .
              </p>
            )}
            {xp !== null && (
              <Button variant="secondary" onClick={onDone}>
                Finish
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
