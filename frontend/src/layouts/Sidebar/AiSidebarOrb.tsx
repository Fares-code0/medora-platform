import { forwardRef } from 'react';

import { type LucideIcon, type LucideProps } from 'lucide-react';

import { MedoraAiLauncherMark } from '@/shared/components/branding';

import './AiSidebarItem.css';

/**
 * The sidebar's Medora AI entry icon: the frosted Medora mark inside a small
 * lit glass sphere — the circular AI button of the navbar and the mobile dock
 * (`MedoraAiLauncher.css`, `AiSphere.css`), scaled to a sidebar row. The row
 * around it carries the same ocean-blue glass (`.medora-ai-nav`).
 *
 * Typed as a LucideIcon so it drops into SidebarItem's icon slot unchanged;
 * the ref reaches the mark's <svg>, and the row's size classes are ignored
 * because the sphere sets its own.
 */
export const AiSidebarOrb: LucideIcon = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>(
  // The row's size and stroke knobs mean nothing to the sphere.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function AiSidebarOrb({ className, size, strokeWidth, ...rest }, ref) {
    return (
      <span aria-hidden="true" className="medora-ai-orb" data-testid="medora-ai-orb">
        <MedoraAiLauncherMark ref={ref} {...rest} />
      </span>
    );
  },
);
AiSidebarOrb.displayName = 'AiSidebarOrb';
