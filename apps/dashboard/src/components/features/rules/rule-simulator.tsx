'use client';

import type { RuleRecord } from '@/hooks/use-rules';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ArrowRight, CheckCircle2, Play, ShieldCheck, XCircle } from 'lucide-react';
import { evaluateRulesForSimulation, type RuleTestResult } from './rule-types';

interface RuleSimulatorProps {
  rules: RuleRecord[];
  testEventJson: string;
  onTestEventJsonChange: (value: string) => void;
  testResults: RuleTestResult[] | { error: string } | null;
  onRunResults: (results: RuleTestResult[] | { error: string }) => void;
}

export function RuleSimulator({
  rules,
  testEventJson,
  onTestEventJsonChange,
  testResults,
  onRunResults,
}: RuleSimulatorProps) {
  const handleRunSimulator = () => {
    onRunResults(evaluateRulesForSimulation(rules, testEventJson));
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <Card className="bg-zinc-900/80 border-zinc-800">
        <CardHeader>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Play className="w-4 h-4 text-success-400" />
            Simulated Event Payload
          </CardTitle>
          <CardDescription>
            Paste a sample event JSON to evaluate against all active project rules in real time.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <textarea
            rows={12}
            aria-label="Simulated event payload JSON"
            value={testEventJson}
            onChange={(e) => onTestEventJsonChange(e.target.value)}
            className="w-full p-3 rounded-none border border-zinc-800 focus:outline-none focus:border-brand-500 text-xs bg-zinc-950/80 text-zinc-200"
          />
          <Button type="button" onClick={handleRunSimulator} className="w-full" variant="primary">
            <Play className="w-4 h-4" />
            Execute Step-by-Step Rule Simulation
          </Button>
        </CardContent>
      </Card>

      <Card className="bg-zinc-900/80 border-zinc-800">
        <CardHeader>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-brand-400" />
            Step-by-Step Evaluation Breakdown
          </CardTitle>
          <CardDescription>Visual execution breakdown for active rules.</CardDescription>
        </CardHeader>
        <CardContent>
          {testResults ? (
            'error' in testResults ? (
              <div
                role="alert"
                className="p-4 bg-danger-950/40 border border-danger-800 text-danger-300 text-xs rounded-none"
              >
                {testResults.error}
              </div>
            ) : Array.isArray(testResults) && testResults.length > 0 ? (
              <div className="space-y-4 max-h-[500px] overflow-y-auto pr-1">
                {testResults.map((res, idx) => (
                  <div
                    key={res.ruleId || idx}
                    className="animate-rise bg-zinc-950 p-4 rounded-none border border-zinc-800 space-y-3"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2">
                      <div>
                        <span className="text-xs font-bold text-zinc-100">{res.ruleName}</span>
                        <div className="text-xs text-zinc-400">Trigger: {res.trigger}</div>
                      </div>
                      <Badge variant={res.matched ? 'emerald' : 'rose'}>
                        {res.matched ? 'MATCHED' : 'NOT MATCHED'}
                      </Badge>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between p-2 rounded-none bg-zinc-900/80">
                        <span className="text-zinc-400 font-medium">1. Trigger Event Match</span>
                        <span className="flex items-center gap-1 font-bold text-xs">
                          {res.matched ? (
                            <span className="text-success-400 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Matched
                            </span>
                          ) : (
                            <span className="text-danger-400 flex items-center gap-1">
                              <XCircle className="w-3.5 h-3.5" /> Mismatched
                            </span>
                          )}
                        </span>
                      </div>

                      {res.matched && (
                        <div className="p-2.5 rounded-none bg-success-950/30 border border-success-800/40 space-y-1.5">
                          <span className="text-success-300 font-bold text-xs flex items-center gap-1">
                            <ArrowRight className="w-3.5 h-3.5 text-success-400" />
                            Actions Executed:
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {Array.isArray(res.actions) &&
                              res.actions.map((act, i) => (
                                <Badge key={i} variant="emerald" className="text-xs">
                                  {act.type === 'award_xp'
                                    ? `+${act.params?.amount || act.amount} XP`
                                    : act.type === 'award_currency'
                                      ? `+${act.params?.amount} ${act.params?.currency}`
                                      : act.type}
                                </Badge>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-zinc-400">
                No active rules to evaluate. Create and activate a rule first.
              </div>
            )
          ) : (
            <div className="py-16 text-center text-xs text-zinc-400 border border-dashed border-zinc-800 rounded-none">
              Run the simulation to see step-by-step trigger matches and action execution cards.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
