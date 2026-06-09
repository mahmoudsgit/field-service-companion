import React, { useEffect, useCallback, useRef } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { sf, claude } from './utils/api';
import StatusBar from './components/StatusBar';
import SetupScreen from './components/SetupScreen';
import HomeScreen from './components/HomeScreen';
import WorkOrderView from './components/WorkOrderView';
import HistoryScreen from './components/HistoryScreen';
import DraftsScreen from './components/DraftsScreen';
import RMAScreen from './components/RMAScreen';
import ExpensesScreen from './components/ExpensesScreen';
import PartsOrdersScreen from './components/PartsOrdersScreen';
import InventoryScreen from './components/InventoryScreen';

function AppShell() {
  const { view, setView, setSfStatus, setClaudeStatus, closeWorkOrder, activeDraft } = useApp();
  const isPopRef = useRef(false);

  // Navigate with browser history
  const navigate = useCallback((newView) => {
    if (newView === view) return;
    window.history.pushState({ view: newView }, '', `#${newView}`);
    setView(newView);
  }, [view, setView]);

  // Handle browser back/forward
  useEffect(() => {
    function handlePopState(e) {
      const targetView = e.state?.view || 'home';
      isPopRef.current = true;
      if (targetView !== 'workorder') {
        closeWorkOrder();
      }
      setView(targetView);
      setTimeout(() => { isPopRef.current = false; }, 0);
    }
    window.addEventListener('popstate', handlePopState);
    // Set initial state
    if (!window.history.state?.view) {
      window.history.replaceState({ view }, '', `#${view}`);
    }
    return () => window.removeEventListener('popstate', handlePopState);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync hash when view changes from non-popstate sources (e.g. closeWorkOrder)
  useEffect(() => {
    if (!isPopRef.current && window.history.state?.view !== view) {
      window.history.pushState({ view }, '', `#${view}`);
    }
  }, [view]);

  useEffect(() => {
    async function checkConnections() {
      try {
        const sfResult = await sf.status();
        setSfStatus(sfResult);
      } catch {
        setSfStatus({ connected: false, error: 'Cannot reach server' });
      }
      try {
        const claudeResult = await claude.status();
        setClaudeStatus(claudeResult);
      } catch {
        setClaudeStatus({ connected: false, error: 'Cannot reach server' });
      }
    }
    checkConnections();
  }, []);

  return (
    <div className="flex flex-col h-full max-w-2xl mx-auto bg-surface-900 border-x border-surface-700/50">
      {/* Top bar */}
      <header className="shrink-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-surface-700/50">
          <div className="flex items-center gap-3">
            {/* Back button */}
            {view === 'workorder' && (
              <button
                onClick={() => window.history.back()}
                className="text-text-muted hover:text-accent text-xl leading-none mr-1 transition-colors"
                aria-label="Back to home"
              >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13 4l-6 6 6 6" />
                </svg>
              </button>
            )}
            {(view === 'setup' || view === 'history' || view === 'drafts' || view === 'rma' || view === 'expenses' || view === 'partsorders' || view === 'inventory') && (
              <button
                onClick={() => window.history.back()}
                className="text-text-muted hover:text-accent text-xl leading-none mr-1 transition-colors"
                aria-label="Back to home"
              >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13 4l-6 6 6 6" />
                </svg>
              </button>
            )}

            <div>
              <h1 className="text-base font-display font-bold tracking-wide text-text-primary">
                {view === 'setup'
                  ? 'SETUP'
                  : view === 'history'
                  ? 'HISTORY'
                  : view === 'drafts'
                  ? 'DRAFTS'
                  : view === 'rma'
                  ? 'RMAs'
                  : view === 'expenses'
                  ? 'EXPENSES'
                  : view === 'partsorders'
                  ? 'PARTS ORDERS'
                  : view === 'inventory'
                  ? 'INVENTORY'
                  : view === 'workorder' && activeDraft
                  ? activeDraft.workOrderNumber
                  : 'FIELD SERVICE'}
              </h1>
              {view === 'home' && (
                <p className="text-text-muted text-xs font-display tracking-wider">
                  CYTOMETER COMPANION
                </p>
              )}
            </div>
          </div>

          {/* Header actions */}
          <div className="flex items-center gap-1">
            {view !== 'setup' && (
              <button
                onClick={() => navigate('setup')}
                className="text-text-muted hover:text-accent transition-colors p-2"
                title="Connection settings"
              >
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="10" cy="10" r="3" />
                  <path d="M10 1.5v2M10 16.5v2M1.5 10h2M16.5 10h2M3.4 3.4l1.4 1.4M15.2 15.2l1.4 1.4M3.4 16.6l1.4-1.4M15.2 4.8l1.4-1.4" />
                </svg>
              </button>
            )}
            <a
              href="/auth/logout"
              className="text-text-muted hover:text-red-400 transition-colors p-2"
              title="Logout"
            >
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 17H4a1 1 0 01-1-1V4a1 1 0 011-1h3" />
                <path d="M14 14l4-4-4-4" />
                <path d="M18 10H8" />
              </svg>
            </a>
          </div>
        </div>

        {/* Status bar */}
        <StatusBar />
      </header>

      {/* Main content */}
      <main className="flex-1 overflow-y-auto">
        {view === 'setup' && <SetupScreen />}
        {view === 'home' && <HomeScreen />}
        {view === 'history' && <HistoryScreen />}
        {view === 'drafts' && <DraftsScreen />}
        {view === 'rma' && <RMAScreen />}
        {view === 'expenses' && <ExpensesScreen />}
        {view === 'partsorders' && <PartsOrdersScreen />}
        {view === 'inventory' && <InventoryScreen />}
        {view === 'workorder' && <WorkOrderView />}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
