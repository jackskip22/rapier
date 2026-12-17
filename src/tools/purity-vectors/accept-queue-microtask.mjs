export function scheduleFollowUp(task) {
  queueMicrotask(task);
}
