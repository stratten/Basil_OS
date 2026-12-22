import { describe, expect, it, vi } from 'vitest';
import { UpdateFlow, type UpdateDriver, type UpdatePromptUi } from './updateFlow';
import type { UpdaterStatus } from './updater';

function harness(options: { accept?: boolean; restart?: boolean } = {}) {
  const flowRef: { current: UpdateFlow | null } = { current: null };
  const emit = (status: UpdaterStatus) => flowRef.current?.handleStatus(status);
  const driver: UpdateDriver & { script: (() => void) | null } = {
    script: null,
    checkForUpdates: vi.fn(async () => {
      driver.script?.();
    }),
    downloadUpdate: vi.fn(async () => {
      emit({ state: 'downloading', percent: 40 });
      emit({ state: 'downloaded', version: '2.0.0' });
    }),
    quitAndInstall: vi.fn(),
  };
  const ui: UpdatePromptUi = {
    offerDownload: vi.fn(async () => options.accept ?? true),
    offerRestart: vi.fn(async () => options.restart ?? true),
    tellUpToDate: vi.fn(async () => {}),
    tellError: vi.fn(async () => {}),
    showProgress: vi.fn(),
  };
  flowRef.current = new UpdateFlow(driver, ui);
  return { flow: flowRef.current, driver, ui, emit };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('UpdateFlow', () => {
  it('offers, downloads, and installs when the person accepts both prompts', async () => {
    const { flow, driver, ui, emit } = harness();
    driver.script = () => emit({ state: 'available', version: '2.0.0' });
    await flow.check(true);
    await settle();
    expect(ui.offerDownload).toHaveBeenCalledWith('2.0.0');
    expect(driver.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(ui.showProgress).toHaveBeenCalledWith(40);
    expect(ui.showProgress).toHaveBeenLastCalledWith(null);
    expect(ui.offerRestart).toHaveBeenCalledWith('2.0.0');
    expect(driver.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('does not download when the offer is declined and allows a later check', async () => {
    const { flow, driver, ui, emit } = harness({ accept: false });
    driver.script = () => emit({ state: 'available', version: '2.0.0' });
    await flow.check(false);
    await settle();
    expect(driver.downloadUpdate).not.toHaveBeenCalled();
    await flow.check(false);
    await settle();
    expect(ui.offerDownload).toHaveBeenCalledTimes(2);
  });

  it('keeps a declined restart pending and offers it again on a manual check without re-checking', async () => {
    const { flow, driver, ui, emit } = harness({ restart: false });
    driver.script = () => emit({ state: 'available', version: '2.0.0' });
    await flow.check(true);
    await settle();
    expect(driver.quitAndInstall).not.toHaveBeenCalled();
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1);
    await flow.check(false);
    await settle();
    expect(ui.offerRestart).toHaveBeenCalledTimes(1);
    await flow.check(true);
    await settle();
    expect(ui.offerRestart).toHaveBeenCalledTimes(2);
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('reports being up to date only for a manual check', async () => {
    const manual = harness();
    manual.driver.script = () => manual.emit({ state: 'not-available' });
    await manual.flow.check(true);
    await settle();
    expect(manual.ui.tellUpToDate).toHaveBeenCalledTimes(1);

    const automatic = harness();
    automatic.driver.script = () => automatic.emit({ state: 'not-available' });
    await automatic.flow.check(false);
    await settle();
    expect(automatic.ui.tellUpToDate).not.toHaveBeenCalled();
  });

  it('reports a check failure only when the check was manual', async () => {
    const manual = harness();
    manual.driver.script = () => manual.emit({ state: 'error', message: 'offline' });
    await manual.flow.check(true);
    await settle();
    expect(manual.ui.tellError).toHaveBeenCalledWith('offline');

    const automatic = harness();
    automatic.driver.script = () => automatic.emit({ state: 'error', message: 'offline' });
    await automatic.flow.check(false);
    await settle();
    expect(automatic.ui.tellError).not.toHaveBeenCalled();
    await automatic.flow.check(false);
    expect(automatic.driver.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('reports a download failure even for an automatic check and clears the progress bar', async () => {
    const { flow, driver, ui, emit } = harness();
    driver.script = () => emit({ state: 'available', version: '2.0.0' });
    driver.downloadUpdate = vi.fn(async () => {
      emit({ state: 'error', message: 'checksum mismatch' });
      throw new Error('checksum mismatch');
    });
    await flow.check(false);
    await settle();
    expect(ui.tellError).toHaveBeenCalledWith('checksum mismatch');
    expect(ui.showProgress).toHaveBeenLastCalledWith(null);
    expect(driver.quitAndInstall).not.toHaveBeenCalled();
  });

  it('returns to idle when the updater is inactive and emits nothing', async () => {
    const { flow, driver } = harness();
    await flow.check(true);
    await flow.check(true);
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('ignores a second check while one is waiting on the person', async () => {
    let release: (accepted: boolean) => void = () => {};
    const { flow, driver, ui, emit } = harness();
    (ui.offerDownload as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<boolean>((resolve) => (release = resolve)),
    );
    driver.script = () => emit({ state: 'available', version: '2.0.0' });
    await flow.check(false);
    await flow.check(true);
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1);
    release(false);
    await settle();
  });
});
