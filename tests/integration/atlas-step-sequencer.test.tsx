import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepSequencer } from '../../apps/web/src/modules/creator/music/StepSequencer';

afterEach(() => vi.unstubAllGlobals());
describe('Remix Studio local sequencer', () => {
  it('exposes 64 editable steps and no autoplay; clear and reset are functional', () => {
    const constructor = vi.fn();
    vi.stubGlobal('AudioContext', constructor);
    render(<StepSequencer />);
    const steps = screen.getAllByRole('button', {name: /step \d+$/});
    expect(steps).toHaveLength(64);
    const first = screen.getByRole('button', {name: 'Kick step 1'});
    expect(first).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', {name: 'Clear pattern'}));
    expect(steps.every(button => button.getAttribute('aria-pressed') === 'false')).toBe(true);
    fireEvent.click(screen.getByRole('button', {name: 'Reset pattern'}));
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(constructor).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: 'Stop sequence'})).toBeDisabled();
  });
  it('exposes local export but does not render or download on mount', () => {
    render(<StepSequencer />);
    expect(screen.queryByRole('link', {name:'Download WAV'})).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name:'Render instrumental WAV'})).toBeEnabled();
  });
  it('reports unsupported audio without claiming playback', async () => {
    vi.stubGlobal('AudioContext', undefined);
    render(<StepSequencer />);
    fireEvent.click(screen.getByRole('button', {name: 'Play sequence'}));
    expect(await screen.findByText(/Audio unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Play sequence'})).toBeEnabled();
  });
});
