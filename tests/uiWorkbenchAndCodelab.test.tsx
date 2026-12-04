// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App.tsx';

describe('React Host Workbench & Interactive #codelab UI', () => {
  beforeEach(() => {
    window.location.hash = '#workbench';
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Host Workbench default scenario (IVI HVAC Storm) with CRC-32 verified and 1 fault', () => {
    render(<App />);
    expect(screen.getByText('QnxPpsTrace')).toBeTruthy();
    expect(screen.getByText('CRC-32 Verified')).toBeTruthy();
    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('1');
    expect(screen.getByText(/Cyclic Publisher Feedback Storm/i)).toBeTruthy();
  });

  it('applies Source-PID Echo Guard counterfactual and drops faults to 0 with -82.4% badge', () => {
    render(<App />);
    const fixBtn = screen.getByTestId('toggle-fix-btn');
    fireEvent.click(fixBtn);

    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('0');
    expect(screen.getByText('-82.4% delta rate')).toBeTruthy();
    expect(screen.getByText('Revert to baseline')).toBeTruthy();

    fireEvent.click(screen.getByTestId('toggle-fix-btn'));
    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('1');
  });

  it('switches to ADAS ENOBUFS Stall scenario and resolves 4 dropped frames via counterfactual', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /ADAS ENOBUFS Stall/i }));
    expect(screen.getByText(/Subscriber Stall & ENOBUFS \(logger_svc\)/i)).toBeTruthy();
    expect(screen.getByText(/4 dropped · 2 ENOBUFS/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId('toggle-fix-btn'));
    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('0');
  });

  it('switches to Medical Schema Drift scenario, shows 5 findings, and jumps to a fault frame', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Medical Schema Drift/i }));
    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('5');
    expect(screen.getByText(/Non-Persistent \[n\] Leak \(cmd_prime\)/i)).toBeTruthy();

    const jumpButtons = screen.getAllByRole('button', { name: /Jump to frame/i });
    fireEvent.click(jumpButtons[0]);
    expect(screen.getByTestId('wire-code-box').textContent).toContain('bolus_rate_ml_hr');
  });

  it('switches to Nominal Cockpit scenario with disabled Verified clean button and 0 faults', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Nominal Cockpit/i }));
    expect(screen.getByTestId('kpi-fault-count').textContent).toBe('0');
    const btn = screen.getByTestId('toggle-fix-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('Verified clean');
  });

  it('scrubs forward and backward through raw QNX /pps wire frames', () => {
    render(<App />);
    expect(screen.getByTestId('frame-counter').textContent).toBe('1 / 34');
    fireEvent.click(screen.getByRole('button', { name: 'Next wire frame' }));
    expect(screen.getByTestId('frame-counter').textContent).toBe('2 / 34');
    fireEvent.click(screen.getByRole('button', { name: 'Previous wire frame' }));
    expect(screen.getByTestId('frame-counter').textContent).toBe('1 / 34');
  });

  it('switches Diagnostics sub-tabs between Findings, Snapshots, and CLI & Export', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Snapshots/i }));
    expect(screen.getByText('/pps/services/hvac/control')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /CLI & Export/i }));
    expect(
      screen.getByText(/node cli\/qnx-ppstrace\.mjs --scenario hvac-storm --verify --json/i)
    ).toBeTruthy();
  });

  it('navigates to Interactive Codelab, answers Step 1 check, and increments progress to 1 / 6', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Interactive Codelab/i }));

    expect(screen.getByTestId('codelab-progress').textContent).toBe('0 / 6 verified');
    expect(screen.getByRole('heading', { name: /QNX \/pps Wire Protocol/i })).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', {
        name: /marks the attribute non-persistent/i
      })
    );
    expect(screen.getByTestId('codelab-progress').textContent).toBe('1 / 6 verified');
    expect(screen.getByTestId('check-feedback').textContent).toContain('Correct.');
  });

  it('navigates across Codelab steps and deep-links directly into Host Workbench', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Interactive Codelab/i }));
    fireEvent.click(screen.getByRole('button', { name: /Next step/i }));
    expect(screen.getByRole('heading', { name: /Cross-Compiling pps_trace_probe\.c/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Diagnosing a Cockpit Cyclic Feedback Storm/i }));
    fireEvent.click(screen.getByTestId('open-in-workbench-btn'));
    expect(screen.getByText(/PPS Pub\/Sub Dependency Graph/i)).toBeTruthy();
  });

  it('opens directly on #codelab route when initialized with #codelab hash', () => {
    window.location.hash = '#codelab';
    render(<App />);
    expect(screen.getByTestId('codelab-step-content')).toBeTruthy();
  });

  it('filters wire frames when clicking a graph node and restores all frames on clear', () => {
    render(<App />);
    expect(screen.getByTestId('frame-counter').textContent).toBe('1 / 34');
    fireEvent.click(screen.getByRole('button', { name: /cluster_hud PID 4150/i }));
    expect(screen.getByTestId('frame-counter').textContent).toBe('1 / 4');
    fireEvent.click(screen.getByRole('button', { name: /Filter: cluster_hud/i }));
    expect(screen.getByTestId('frame-counter').textContent).toBe('1 / 34');
  });

  it('shows immediate corrective explanation on a wrong Codelab quiz selection without marking verified', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Interactive Codelab/i }));
    fireEvent.click(
      screen.getByRole('button', { name: /casts the attribute value to a 64-bit IEEE/i })
    );
    expect(screen.getByTestId('codelab-progress').textContent).toBe('0 / 6 verified');
    expect(screen.getByTestId('check-feedback').textContent).toContain('Encoding type :n:');
  });
});
