import React, { useState, useEffect } from 'react';
import { sf, claude, health } from '../utils/api';
import { useApp } from '../context/AppContext';

export default function SetupScreen() {
  const { setSfStatus, setClaudeStatus, setView, sfStatus, claudeStatus } = useApp();
  const [sfLoading, setSfLoading] = useState(false);
  const [claudeLoading, setClaudeLoading] = useState(false);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaResult, setSchemaResult] = useState(null);
  const [serverOk, setServerOk] = useState(null);

  useEffect(() => {
    checkServer();
  }, []);

  async function checkServer() {
    try {
      await health();
      setServerOk(true);
    } catch {
      setServerOk(false);
    }
  }

  async function testSalesforce() {
    setSfLoading(true);
    try {
      const result = await sf.status();
      setSfStatus(result);
    } catch (err) {
      setSfStatus({ connected: false, error: err.message });
    }
    setSfLoading(false);
  }

  async function testClaude() {
    setClaudeLoading(true);
    try {
      const result = await claude.status();
      setClaudeStatus(result);
    } catch (err) {
      setClaudeStatus({ connected: false, error: err.message });
    }
    setClaudeLoading(false);
  }

  async function loadSchema() {
    setSchemaLoading(true);
    setSchemaResult(null);
    try {
      const schema = await sf.getSchema();
      setSchemaResult({ ok: true, data: schema });
    } catch (err) {
      setSchemaResult({ ok: false, error: err.message });
    }
    setSchemaLoading(false);
  }

  const allOk = sfStatus?.connected && claudeStatus?.connected;

  return (
    <div className="min-h-full flex flex-col">
      {/* Header */}
      <div className="px-5 pt-6 pb-6 border-b border-surface-700/50">
        <h1 className="text-xl font-display font-bold tracking-wide text-text-primary">SETUP & CONNECTION</h1>
        <p className="text-text-muted text-sm mt-1">
          Verify your API connections before using the app
        </p>
      </div>

      <div className="flex-1 px-4 py-6 flex flex-col gap-5 max-w-lg mx-auto w-full stagger-children">
        {/* Server status */}
        <div className="card p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-display font-semibold text-text-primary text-sm tracking-wide">BACKEND SERVER</p>
              <p className="text-xs text-text-muted mt-0.5">Express API server</p>
            </div>
            {serverOk === null && <span className="status-idle">Checking...</span>}
            {serverOk === true && <span className="status-ok">Connected</span>}
            {serverOk === false && <span className="status-err">Unreachable</span>}
          </div>
          {serverOk === false && (
            <p className="text-danger text-sm mt-3">
              Cannot reach the server. Make sure you ran <code className="bg-surface-700 px-1.5 py-0.5 rounded text-accent font-display text-xs">npm start</code> and
              the app is deployed correctly.
            </p>
          )}
        </div>

        {/* Salesforce */}
        <div className="card p-4 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <p className="font-display font-semibold text-text-primary text-sm tracking-wide">SALESFORCE</p>
              <p className="text-xs text-text-muted mt-0.5">REST API connection</p>
              {sfStatus && !sfStatus.connected && sfStatus.error && (
                <p className="text-danger text-xs mt-2 break-words">{sfStatus.error}</p>
              )}
            </div>
            {sfStatus === null && <span className="status-idle shrink-0">Not tested</span>}
            {sfStatus?.connected && <span className="status-ok shrink-0">Connected</span>}
            {sfStatus && !sfStatus.connected && <span className="status-err shrink-0">Error</span>}
          </div>

          <button
            className="btn-secondary w-full"
            onClick={testSalesforce}
            disabled={sfLoading || serverOk === false}
          >
            {sfLoading ? 'Testing...' : 'Test Salesforce Connection'}
          </button>

          {sfStatus?.connected && (
            <button
              className="btn-ghost w-full text-sm"
              onClick={loadSchema}
              disabled={schemaLoading}
            >
              {schemaLoading ? 'Loading schema...' : 'Load Field Schema'}
            </button>
          )}

          {schemaResult && (
            <div
              className={`rounded-lg p-3 text-xs font-display overflow-x-auto ${
                schemaResult.ok ? 'bg-surface-900 border border-surface-700' : 'bg-danger/10 text-danger border border-danger/20'
              }`}
            >
              {schemaResult.ok ? (
                <div>
                  <p className="font-bold mb-2 text-text-secondary uppercase tracking-wider text-[10px]">
                    Work Order fields ({schemaResult.data.workOrder?.length || 0} found):
                  </p>
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {schemaResult.data.workOrder?.map((f) => (
                      <div key={f.name} className="text-text-muted">
                        <span className="text-text-primary font-semibold">{f.name}</span>
                        {' - '}
                        {f.label} ({f.type})
                        {f.picklistValues?.length ? (
                          <span className="text-accent"> [{f.picklistValues.join(', ')}]</span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {schemaResult.data.workOrderError && (
                    <p className="text-warn mt-2">{schemaResult.data.workOrderError}</p>
                  )}
                </div>
              ) : (
                schemaResult.error
              )}
            </div>
          )}

          <div className="text-xs text-text-muted bg-surface-900 rounded-lg p-3 border border-surface-700/50">
            <p className="font-display font-semibold text-text-secondary mb-1 uppercase tracking-wider text-[10px]">Configure credentials:</p>
            <p>
              Set <code className="bg-surface-700 px-1 rounded text-accent">SALESFORCE_USERNAME</code>,{' '}
              <code className="bg-surface-700 px-1 rounded text-accent">SALESFORCE_PASSWORD</code> in your .env file.
            </p>
          </div>
        </div>

        {/* Claude */}
        <div className="card p-4 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <p className="font-display font-semibold text-text-primary text-sm tracking-wide">CLAUDE AI</p>
              <p className="text-xs text-text-muted mt-0.5">Note cleanup & serial extraction</p>
              {claudeStatus && !claudeStatus.connected && claudeStatus.error && (
                <p className="text-danger text-xs mt-2 break-words">{claudeStatus.error}</p>
              )}
            </div>
            {claudeStatus === null && <span className="status-idle shrink-0">Not tested</span>}
            {claudeStatus?.connected && <span className="status-ok shrink-0">Connected</span>}
            {claudeStatus && !claudeStatus.connected && (
              <span className="status-err shrink-0">Error</span>
            )}
          </div>

          <button
            className="btn-secondary w-full"
            onClick={testClaude}
            disabled={claudeLoading || serverOk === false}
          >
            {claudeLoading ? 'Testing...' : 'Test Claude Connection'}
          </button>

          <div className="text-xs text-text-muted bg-surface-900 rounded-lg p-3 border border-surface-700/50">
            <p className="font-display font-semibold text-text-secondary mb-1 uppercase tracking-wider text-[10px]">Configure:</p>
            <p>
              Set <code className="bg-surface-700 px-1 rounded text-accent">ANTHROPIC_API_KEY</code> in your .env file.
            </p>
          </div>
        </div>

        {/* Continue button */}
        <button
          className="btn-primary text-base py-4 mt-2"
          onClick={() => setView('home')}
        >
          {allOk ? 'All Connected - Go to App' : 'Continue Anyway'}
        </button>

        {!allOk && (
          <p className="text-center text-xs text-text-muted">
            You can continue without full connectivity - drafts save locally and you can
            submit when connected.
          </p>
        )}
      </div>
    </div>
  );
}
