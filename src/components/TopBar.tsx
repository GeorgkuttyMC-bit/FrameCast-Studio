import { WorkspaceTab } from '../types/studio';

interface TopBarProps {
  activeSection: WorkspaceTab;
  onJumpToSection: (section: WorkspaceTab) => void;
  onPrimaryAction: () => void;
  isPipelineRunning: boolean;
}

const NAV_ITEMS: { id: WorkspaceTab; label: string }[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'pipeline', label: 'Workflow' },
  { id: 'storyboard', label: 'Storyboard' },
  { id: 'export', label: 'Review & Export' },
];

export function TopBar({
  activeSection,
  onJumpToSection,
  onPrimaryAction,
  isPipelineRunning,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Single-line wordmark */}
        <button
          type="button"
          onClick={() => onJumpToSection('studio')}
          className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600"
        >
          FrameCast Studio
        </button>

        {/* Zone 2: 4 clean single-line section links (visible on desktop; all workflows are in one scrollable window) */}
        <nav aria-label="Workflow sections" className="hidden md:flex items-center gap-6">
          {NAV_ITEMS.map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onJumpToSection(item.id)}
                className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  active ? 'text-slate-900' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 right-0 bottom-0 h-0.5 bg-blue-600"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            disabled={isPipelineRunning}
            className="px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            {isPipelineRunning ? 'Generating...' : 'Generate Video'}
          </button>
        </div>
      </div>
    </header>
  );
}
