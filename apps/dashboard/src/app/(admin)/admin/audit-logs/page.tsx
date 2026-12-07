'use client';

import { formatDateTime } from '@/lib/format';
import { apiFetch } from '@/lib/api-client';
import { useEffect, useState } from 'react';
import { ShieldAlert, AlertTriangle, Info, Search } from 'lucide-react';
import { Dropdown } from '@/components/ui/dropdown';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';

interface AuditRecord {
  id: string;
  organizationId?: string | null;
  projectId?: string | null;
  actorType: string;
  actorId: string;
  action: string;
  severity: 'info' | 'warning' | 'critical';
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

const severityOptions = [
  { value: '', label: 'All Severities' },
  { value: 'info', label: 'Info' },
  { value: 'warning', label: 'Warning' },
  { value: 'critical', label: 'Critical' },
];

export default function AdminAuditLogsPage() {
  const [logs, setLogs] = useState<AuditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    fetchAuditLogs();
  }, [severityFilter]);

  const fetchAuditLogs = async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (severityFilter) query.set('severity', severityFilter);

      const res = await apiFetch(`/api/admin/audit-logs?${query.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setLogs(data.auditLogs || []);
        setError(null);
      } else {
        const err = await res.json().catch(() => ({}));
        setError(err.message || 'Failed to fetch global audit logs');
      }
    } catch {
      setError('Network error fetching audit logs');
    } finally {
      setLoading(false);
    }
  };

  const filteredLogs = logs.filter(
    (l) =>
      l.action.toLowerCase().includes(search.toLowerCase()) ||
      l.actorId.toLowerCase().includes(search.toLowerCase()) ||
      l.resourceId.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform Audit Logs"
        description="Security events and admin changes across this server."
        actions={
          <>
<div className="flex items-center gap-3">
          <Dropdown
            options={severityOptions}
            value={severityFilter}
            onChange={setSeverityFilter}
            placeholder="All Severities"
            theme="rose"
            className="w-44"
          />

          <div className="w-full sm:w-56">
            <Input
              leftIcon={<Search className="w-4 h-4" />}
              placeholder="Search logs..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
          </>
        }
      />

      {error && (
        <div role="alert" className="flex items-center justify-between gap-4 p-4 bg-danger-950/40 border border-danger-800 text-danger-300 text-xs">
          <span>{error}</span>
          <button type="button" onClick={fetchAuditLogs} className="px-2.5 py-1 border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800">
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-xs text-zinc-400 flex items-center justify-center gap-2">
          <div className="w-4 h-4 border-2 border-danger-500 border-t-transparent rounded-full animate-spin" />
          Loading audit trail...
        </div>
      ) : (
        <div className="border border-zinc-800 bg-zinc-950 overflow-hidden">
          <div tabIndex={0} role="region" aria-label="Table" className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-900 border-b border-zinc-800 text-zinc-400 font-bold text-xs">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Resource Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-900 text-zinc-300">
                {filteredLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-zinc-900/60 transition">
                    <td className="px-4 py-3 text-zinc-400 whitespace-nowrap">
                      {formatDateTime(l.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      {l.severity === 'critical' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 border border-danger-800 bg-danger-950/60 text-danger-400">
                          <ShieldAlert className="w-3 h-3 text-danger-400" />
                          Critical
                        </span>
                      ) : l.severity === 'warning' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 border border-warning-800 bg-warning-950/60 text-warning-400">
                          <AlertTriangle className="w-3 h-3 text-warning-400" />
                          Warning
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 border border-zinc-800 bg-zinc-900 text-zinc-400">
                          <Info className="w-3 h-3 text-zinc-400" />
                          Info
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-semibold text-zinc-100">{l.action}</td>
                    <td className="px-4 py-3">
                      <span className="text-zinc-400">{l.actorType}:</span>{' '}
                      <span className="text-zinc-200">{l.actorId}</span>
                    </td>
                    <td className="px-4 py-3 text-zinc-400">
                      {l.resourceType} ({l.resourceId})
                    </td>
                  </tr>
                ))}
                {filteredLogs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-zinc-400">
                      No audit records found matching criteria.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
