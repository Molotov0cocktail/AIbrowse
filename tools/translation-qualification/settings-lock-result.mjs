/** A deliberate owner crash is required; timeout termination never substitutes for it. */
export function evaluateSettingsLock(result) {
  const { owner, contender, recovery, execution, retainedTemp, sourcesStable } = result ?? {};
  return !!(
    sourcesStable === true &&
    execution?.timeout === false &&
    execution.owner === 91 &&
    execution.contender === 0 &&
    execution.recovery === 0 &&
    owner?.acquired === true &&
    owner.writerConstructed === true &&
    owner.beforeRevision === 0 &&
    owner.afterRevision === 1 &&
    owner.writes === 1 &&
    owner.ready === true &&
    owner.secondInstanceSeen === true &&
    owner.webContentsCount === 0 &&
    owner.networkAttempts === 0 &&
    owner.error === undefined &&
    owner.injectedExit === 91 &&
    owner.willQuit === false &&
    owner.fault?.point === 'after-fsync-before-rename' &&
    owner.fault.fsynced === true &&
    owner.fault.tempRevision === 2 &&
    owner.fault.committedRevision === 1 &&
    /^[a-f0-9]{64}$/.test(owner.committedSha256) &&
    owner.fault.committedSha256 === owner.committedSha256 &&
    contender?.acquired === false &&
    contender.writerConstructed === false &&
    contender.writes === 0 &&
    contender.networkAttempts === 0 &&
    contender.completed === true &&
    contender.willQuit === true &&
    contender.error === undefined &&
    recovery?.acquired === true &&
    recovery.writerConstructed === true &&
    recovery.beforeRevision === 1 &&
    recovery.afterRevision === 2 &&
    recovery.savedTarget === 'ja' &&
    recovery.writes === 1 &&
    recovery.webContentsCount === 0 &&
    recovery.networkAttempts === 0 &&
    recovery.completed === true &&
    recovery.willQuit === true &&
    recovery.error === undefined &&
    retainedTemp?.name === owner.fault.temp &&
    /^[a-f0-9]{64}$/.test(retainedTemp.sha256) &&
    retainedTemp.sha256 === owner.fault.tempSha256 &&
    retainedTemp.revision === 2 &&
    retainedTemp.translationMode === 'translation'
  );
}
