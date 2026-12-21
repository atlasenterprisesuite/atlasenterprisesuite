import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StemStudio } from '../../apps/web/src/modules/creator/music/StemStudio';
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('Local stem estimates',()=>{
  it('requires explicit file permission and does not generate outputs on mount',()=>{
    render(<StemStudio/>);
    expect(screen.getByRole('button',{name:'Process local audio'})).toBeDisabled();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(/not AI vocal separation/)).toBeInTheDocument();
  });
  it('runs deterministic synthetic demo and releases temporary results',async()=>{
    const create=vi.fn(()=> 'blob:synthetic-audio');
    const revoke=vi.fn();
    vi.stubGlobal('URL',class extends URL {static createObjectURL=create;static revokeObjectURL=revoke;});
    vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
    render(<StemStudio/>);
    fireEvent.click(screen.getByRole('button',{name:'Run synthetic demo'}));
    expect(await screen.findByRole('link',{name:'Download atlas-melody.mid'}, {timeout:5000})).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByRole('button',{name:'Clear results'}));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(revoke).toHaveBeenCalledTimes(4);
  });
});
