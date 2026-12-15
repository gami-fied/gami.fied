'use client';

import type { RuleRecord } from '@/hooks/use-rules';
import type { SortState } from '@/hooks/use-sort';
import { AdminOnly } from '@/components/ui/admin-only';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { TableSkeleton } from '@/components/ui/skeleton';
import {
  SortableHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Edit2, History, Search, Trash2, Zap } from 'lucide-react';
import { ActionChip } from './rule-action-chip';
import { describeRuleConditions, type StoredAction } from './rule-types';

interface RulesTableProps {
  rules: RuleRecord[];
  sortedRules: RuleRecord[];
  sort: SortState<'name' | 'trigger' | 'status'>;
  loading: boolean;
  isAdminOrOwner: boolean;
  onToggleEnabled: (rule: RuleRecord) => void;
  onTrace: (rule: RuleRecord) => void;
  onHistory: (rule: RuleRecord) => void;
  onEdit: (rule: RuleRecord) => void;
  onDelete: (ruleId: string) => void;
}

export function RulesTable({
  rules,
  sortedRules,
  sort,
  loading,
  isAdminOrOwner,
  onToggleEnabled,
  onTrace,
  onHistory,
  onEdit,
  onDelete,
}: RulesTableProps) {
  return (
    <Card className="bg-zinc-900/80 border-zinc-800">
      <CardContent className="p-0">
        {loading && rules.length === 0 ? (
          <TableSkeleton rows={6} />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={Zap}
            title="No rules yet"
            description="Rules award XP and achievements when events happen. Create one to get started."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead sortKey="name" sort={sort}>Rule Name</SortableHead>
                <SortableHead sortKey="trigger" sort={sort}>Trigger Event</SortableHead>
                <TableHead>Conditions</TableHead>
                <TableHead>Actions</TableHead>
                <SortableHead sortKey="status" sort={sort}>Status</SortableHead>
                <TableHead className="text-right">Manage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedRules.map((rule) => {
                const conditionLabel = describeRuleConditions(rule.conditions);
                return (
                  <TableRow key={rule.id}>
                    <TableCell>
                      <div>
                        <div className="text-xs font-semibold text-zinc-200">
                          {rule.name}
                          {rule.draft && <Badge variant="amber" className="ml-2">Draft waiting</Badge>}
                        </div>
                        {rule.description && (
                          <div className="text-xs text-zinc-400">{rule.description}</div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="orange">{rule.trigger}</Badge>
                    </TableCell>
                    <TableCell className="text-xs text-zinc-400">
                      {conditionLabel ? (
                        <span className="text-xs bg-zinc-950 px-2 py-1 rounded-none border border-zinc-800">
                          {conditionLabel}
                        </span>
                      ) : (
                        <span className="text-zinc-400 italic">Always executes</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="flex flex-wrap gap-1">
                        {Array.isArray(rule.actions) ? (
                          (rule.actions as StoredAction[]).map((act, idx) => (
                            <ActionChip key={idx} action={act} />
                          ))
                        ) : (
                          <Badge variant="emerald">Custom Actions</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        disabled={!isAdminOrOwner}
                        title={
                          !isAdminOrOwner
                            ? 'Needs an owner or admin to toggle rule status'
                            : undefined
                        }
                        aria-pressed={rule.enabled}
                        onClick={() => isAdminOrOwner && onToggleEnabled(rule)}
                        className={`px-2.5 py-1 rounded-full text-xs font-bold border transition ${
                          rule.enabled
                            ? 'bg-success-950/60 text-success-300 border-success-800/50'
                            : 'bg-zinc-800 text-zinc-400 border-zinc-700'
                        } ${!isAdminOrOwner ? 'opacity-50 cursor-not-allowed' : ''}`}
                      >
                        {rule.enabled ? 'ACTIVE' : 'DISABLED'}
                      </button>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onTrace(rule)}
                          className="p-2 text-zinc-400 hover:text-white transition"
                          title="Why did this fire?"
                          aria-label="Why did this fire?"
                        >
                          <Search className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onHistory(rule)}
                          className="p-2 text-zinc-400 hover:text-white transition"
                          title="History"
                          aria-label="History"
                        >
                          <History className="w-4 h-4" />
                        </button>
                        <AdminOnly>
                          <button
                            type="button"
                            onClick={() => onEdit(rule)}
                            className="p-1.5 transition text-zinc-400 hover:text-zinc-200"
                            title="Edit Rule"
                            aria-label="Edit Rule"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                        </AdminOnly>
                        <AdminOnly>
                          <button
                            type="button"
                            onClick={() => onDelete(rule.id)}
                            className="p-1.5 transition text-zinc-400 hover:text-danger-400"
                            title="Delete Rule"
                            aria-label="Delete Rule"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </AdminOnly>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
