import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { PanelLeftClose, Search } from "lucide-react";
import { NavLink } from "react-router-dom";
import { cn } from "@/lib/cn";
import { NAV, SETTINGS_PAGE } from "@/app/lib/nav";
import { SEARCH_ARIA_KEYS, SEARCH_KEYS } from "@/lib/platform";
import { MoireMark } from "@/components/ui/Logo";
import { Tooltip } from "@/components/ui/Tooltip";
import { ActivityIndicator } from "@/features/activity/components/ActivityIndicator";
import { BackButton } from "./HistoryButtons";
import { UpdateNotice } from "@/features/update/components/UpdateNotice";

type Status = string;

// Module scope: a component defined inside Sidebar is a new type on every
// render, which remounts every link.
const NavButton = ({
  label,
  path,
  icon: Icon,
  collapsed,
}: {
  label: string;
  path: string;
  icon: LucideIcon;
  collapsed: boolean;
}) => {
  // A real link: opens in a new tab on middle/ctrl-click and shows its
  // URL on hover. `end` for "/" (All Images) alone, which every route is under.
  return (
    <CollapsedTip collapsed={collapsed} content={label}>
      <NavLink
        to={path}
        end={path === "/"}
        aria-label={collapsed ? label : undefined}
        className={({ isActive }) =>
          cn(
            "relative w-full flex items-center gap-3 rounded-lg text-sm transition-colors",
            collapsed ? "justify-center px-0 py-2.5" : "px-3 py-2",
            isActive
              ? "bg-raised text-neutral-50 font-medium"
              : "text-muted hover:bg-raised/60 hover:text-neutral-100",
          )
        }
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-full bg-brand-400" />
            )}
            <Icon size={18} />
            {!collapsed && <span className="truncate">{label}</span>}
          </>
        )}
      </NavLink>
    </CollapsedTip>
  );
};

/** Collapsed to icons, a row names itself in a bubble on hover. */
function CollapsedTip({ collapsed, content, children }: { collapsed: boolean; content: string; children: ReactNode }) {
  if (!collapsed) return children;
  return (
    <Tooltip content={content} bubble className="flex w-full justify-center">
      {children}
    </Tooltip>
  );
}

export function Sidebar({
  status = "loading",
  collapsed = false,
  onToggle,
  onSearch,
}: {
  status?: Status;
  collapsed?: boolean;
  onToggle?: () => void;
  /** Opens the Ctrl/Cmd+K search. */
  onSearch?: () => void;
}) {
  return (
    <aside className="h-dvh w-full bg-sunken shadow-rail flex flex-col overflow-hidden">
      {/* Brand: same 64px height and border as every page header, so the
          two read as one line across the app. Collapsed, the mark itself
          is the expand control. */}
      <div
        className={cn(
          // box-content: 64px of row plus the 1px border, exactly like the
          // page header (min-h-16 inside, border on the outer element).
          "h-16 box-content shrink-0 flex items-center border-b border-line select-none",
          collapsed ? "justify-center px-0" : "pl-4 pr-2 gap-2.5",
        )}
      >
        {collapsed && onToggle ? (
          <button
            onClick={onToggle}
            aria-label="Expand sidebar"
            className="p-1.5 rounded-lg hover:bg-raised/60"
          >
            <MoireMark size={28} />
          </button>
        ) : (
          <MoireMark size={28} />
        )}
        {!collapsed && (
          <>
            <span className="text-lg font-semibold text-neutral-50">Moiré</span>
            <div className="ml-auto flex items-center gap-0.5">
              {onToggle && (
                <button
                  onClick={onToggle}
                  aria-label="Collapse sidebar"
                  className="hidden md:inline-flex p-1.5 rounded-lg text-faint hover:text-neutral-100 hover:bg-raised/60 transition-colors"
                >
                  <PanelLeftClose size={18} />
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {onSearch && (
          <CollapsedTip collapsed={collapsed} content={`Search (${SEARCH_KEYS})`}>
            <button
              type="button"
              onClick={onSearch}
              aria-label="Search"
              aria-keyshortcuts={SEARCH_ARIA_KEYS}
              className={cn(
                "w-full flex items-center gap-3 rounded-lg text-sm text-muted transition-colors hover:bg-raised/60 hover:text-neutral-100",
                collapsed ? "justify-center px-0 py-2.5" : "px-3 py-2",
              )}
            >
              <Search size={18} />
              {!collapsed && (
                <>
                  <span className="flex-1 text-left">Search</span>
                  <kbd className="font-sans text-xs text-faint">{SEARCH_KEYS}</kbd>
                </>
              )}
            </button>
          </CollapsedTip>
        )}
        {NAV.map((group, gi) => (
          <div key={gi} className="space-y-1">
            {group.section && !collapsed && (
              <div className="px-3 mb-1 text-xs font-medium text-faint">
                {group.section}
              </div>
            )}
            {group.section && collapsed && gi > 0 && (
              <div className="mx-2 mb-2 border-t border-line" />
            )}
            {group.items.map((it) => (
              <NavButton key={it.path} {...it} collapsed={collapsed} />
            ))}
          </div>
        ))}
        {/* Under the last page (Rules), apart from them. Expanded: back and
            forward side by side; collapsed: hovering back floats a forward
            button past the sidebar's edge. */}
        <div className="hidden [@media(hover:hover)_and_(pointer:fine)]:block">
          <div className={cn("mb-3 border-t border-line", collapsed && "mx-2")} />
          <BackButton expanded={!collapsed} className={collapsed ? "w-full justify-center py-2.5" : undefined} />
        </div>
      </nav>

      {/* Footer. The backend only earns a line when something is wrong
          (a permanent "Connected" is noise), background work while it runs. */}
      <div className="px-3 py-3 border-t border-line space-y-1">
        <ActivityIndicator collapsed={collapsed} />
        {status === "offline" && (
          <CollapsedTip collapsed={collapsed} content="Can't reach the Moiré backend">
            <div
              className={cn(
                "flex w-full items-center gap-3 py-2 text-xs text-red-300",
                collapsed ? "justify-center" : "px-3",
              )}
              role="status"
              aria-label={collapsed ? "Backend offline" : undefined}
            >
              {/* The dot sits in the nav rows' 18px icon column, so it and
                  its label line up with Settings below. */}
              <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                <span className="h-2 w-2 rounded-full bg-red-400" />
              </span>
              {!collapsed && <span>Backend offline</span>}
            </div>
          </CollapsedTip>
        )}
        <UpdateNotice collapsed={collapsed} />
        <NavButton {...SETTINGS_PAGE} collapsed={collapsed} />
      </div>
    </aside>
  );
}
