// AUDIT.md Q2 (placeholder switches and mock tools) and Q3 (Tools tab forgot
// the last tool).
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import store from 'store';
import ToolsScreen, { LAST_TOOL_KEY, PLANNED_TOOLS, rememberedToolId } from './toolsScreen';
import MenuExampleTabular from './tabular_menu';

const header = () => document.querySelector('.screenHeader .header_person_name').textContent;

describe('menu bar', () => {
  it('has no placeholder switches', () => {
    render(<MenuExampleTabular tabSelectCallback={() => {}} setToggle={() => {}} toggleState={{}} applicationErrors={[]} />);
    for (const label of ['Tolta', 't2', 'Faces']) expect(screen.queryByText(label)).toBeNull();
    expect(screen.getByText('Only Unlabeled Faces')).toBeInTheDocument();
    expect(screen.getByText('Only Unverified Faces')).toBeInTheDocument();
  });
});

describe('Tools sidebar', () => {
  it('shows the planned tools grayed out, with what they would do, and they do not open', () => {
    render(<ToolsScreen uploads={[]} serverStatsLoading={true} />);
    for (const tool of PLANNED_TOOLS) {
      const button = screen.getByRole('button', { name: tool.name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveClass('sidebarToolDisabled');
      expect(button.title).toContain(tool.blurb);
      fireEvent.click(button);
    }
    expect(header()).toBe('Upload Photos');
    expect(screen.queryByText('Mock option')).toBeNull();
  });

  it('reopens on the last tool used, across a reload', () => {
    const first = render(<ToolsScreen uploads={[]} serverStatsLoading={true} />);
    fireEvent.click(screen.getByRole('button', { name: 'Server Stats' }));
    expect(header()).toBe('Server Stats');
    first.unmount();

    render(<ToolsScreen uploads={[]} serverStatsLoading={true} />);
    expect(header()).toBe('Server Stats');
  });

  it('never reopens straight into Google Photos (it starts locked), or an unknown tool', () => {
    store.set(LAST_TOOL_KEY, 'google-photos');
    expect(rememberedToolId()).toBe('upload');
    store.set(LAST_TOOL_KEY, 'duplicate-finder');
    expect(rememberedToolId()).toBe('upload');
    store.set(LAST_TOOL_KEY, 'rotation-review');
    expect(rememberedToolId()).toBe('rotation-review');
  });
});
