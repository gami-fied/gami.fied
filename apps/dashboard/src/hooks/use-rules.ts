import { apiJson } from '@/lib/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

export interface RuleDraftPayload {
  name: string;
  description: string | null;
  trigger: string;
  conditions: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
}

export interface RuleRecord {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  trigger: string;
  conditions: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
  /** Edits saved but not live yet. */
  draft?: RuleDraftPayload | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRuleInput {
  name: string;
  description?: string;
  trigger: string;
  conditions?: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
  enabled?: boolean;
}

export type UpdateRulePatch = Partial<{
  name: string;
  description: string | null;
  trigger: string;
  conditions: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
}>;

export interface RuleDraftInput {
  name: string;
  description: string;
  trigger: string;
  conditions: unknown;
  actions: unknown;
}

export interface RuleMutationResponse {
  warnings?: string[];
  data?: RuleRecord;
  [key: string]: unknown;
}

export const ruleKeys = {
  all: ['rules'] as const,
  list: (projectId: string | null) => ['rules', projectId] as const,
};

export function useRules(projectId: string | null) {
  const queryClient = useQueryClient();
  const listKey = ruleKeys.list(projectId);

  const rulesQuery = useQuery<RuleRecord[], Error>({
    queryKey: listKey,
    enabled: Boolean(projectId),
    // Keep the current project's list rendered during background refetches or cache resets after writes.
    placeholderData: (previousData, previousQuery) =>
      projectId && previousQuery?.queryKey[1] === projectId ? previousData : undefined,
    queryFn: async () => {
      const json = await apiJson<{ data?: RuleRecord[] }>(`/api/projects/${projectId}/rules`);
      return json.data ?? [];
    },
  });

  const fetchRules = useCallback(async () => {
    if (!projectId) return;
    await queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
  }, [projectId, queryClient]);

  const createMutation = useMutation({
    mutationFn: async (data: CreateRuleInput) => {
      if (!projectId) return null;
      return apiJson<RuleMutationResponse>(`/api/projects/${projectId}/rules`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    onSuccess: () => {
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ ruleId, patch }: { ruleId: string; patch: UpdateRulePatch }) => {
      if (!projectId) return null;
      return apiJson<RuleMutationResponse>(`/api/projects/${projectId}/rules/${ruleId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    },
    onMutate: async ({ ruleId, patch }) => {
      if (!projectId) return undefined;
      const key = ruleKeys.list(projectId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<RuleRecord[]>(key);
      if (previous) {
        queryClient.setQueryData<RuleRecord[]>(
          key,
          previous.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule))
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (projectId && context?.previous) {
        queryClient.setQueryData(ruleKeys.list(projectId), context.previous);
      }
    },
    onSettled: () => {
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
      }
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (ruleId: string) => {
      if (!projectId) return;
      await apiJson<unknown>(`/api/projects/${projectId}/rules/${ruleId}`, {
        method: 'DELETE',
      });
    },
    onMutate: async (ruleId) => {
      if (!projectId) return undefined;
      const key = ruleKeys.list(projectId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<RuleRecord[]>(key);
      if (previous) {
        queryClient.setQueryData<RuleRecord[]>(
          key,
          previous.filter((rule) => rule.id !== ruleId)
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (projectId && context?.previous) {
        queryClient.setQueryData(ruleKeys.list(projectId), context.previous);
      }
    },
    onSettled: () => {
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
      }
    },
  });

  const saveDraftMutation = useMutation({
    mutationFn: async ({ ruleId, draft }: { ruleId: string; draft: RuleDraftInput }) => {
      if (!projectId) return null;
      return apiJson<RuleMutationResponse>(`/api/projects/${projectId}/rules/${ruleId}/draft`, {
        method: 'PUT',
        body: JSON.stringify(draft),
      });
    },
    onSuccess: () => {
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
      }
    },
  });

  const discardDraftMutation = useMutation({
    mutationFn: async (ruleId: string) => {
      if (!projectId) return;
      await apiJson<unknown>(`/api/projects/${projectId}/rules/${ruleId}/draft`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: ruleKeys.list(projectId) });
      }
    },
  });

  const previewMutation = useMutation({
    mutationFn: async ({ rulePayload, eventPayload }: { rulePayload: unknown; eventPayload: unknown }) => {
      if (!projectId) return null;
      return apiJson<unknown>(`/api/projects/${projectId}/rules/preview`, {
        method: 'POST',
        body: JSON.stringify({
          rule: rulePayload,
          event: eventPayload,
        }),
      });
    },
  });

  const createRule = useCallback(
    (data: CreateRuleInput) => createMutation.mutateAsync(data),
    [createMutation]
  );

  const updateRule = useCallback(
    (ruleId: string, patch: UpdateRulePatch) => updateMutation.mutateAsync({ ruleId, patch }),
    [updateMutation]
  );

  const deleteRule = useCallback(
    (ruleId: string) => deleteMutation.mutateAsync(ruleId),
    [deleteMutation]
  );

  const saveDraft = useCallback(
    (ruleId: string, draft: RuleDraftInput) => saveDraftMutation.mutateAsync({ ruleId, draft }),
    [saveDraftMutation]
  );

  const discardDraft = useCallback(
    (ruleId: string) => discardDraftMutation.mutateAsync(ruleId),
    [discardDraftMutation]
  );

  const previewRule = useCallback(
    (rulePayload: unknown, eventPayload: unknown) =>
      previewMutation.mutateAsync({ rulePayload, eventPayload }),
    [previewMutation]
  );

  return {
    rules: rulesQuery.data ?? [],
    loading: rulesQuery.isLoading,
    error: rulesQuery.error?.message ?? null,
    fetchRules,
    createRule,
    updateRule,
    deleteRule,
    saveDraft,
    discardDraft,
    previewRule,
    isCreating: createMutation.isPending,
    isUpdating: updateMutation.isPending,
    isDeleting: deleteMutation.isPending,
    isSavingDraft: saveDraftMutation.isPending,
    isDiscardingDraft: discardDraftMutation.isPending,
  };
}
