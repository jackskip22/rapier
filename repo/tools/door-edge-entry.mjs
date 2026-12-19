import {handleMcp, RapierDocument, RapierBudget} from '../mcp/worker.mjs';
import {RapierLiveRelay} from '../mcp/live-relay.mjs';

export {RapierDocument, RapierBudget, RapierLiveRelay};

export default {
  fetch(request, env) {
    return handleMcp(request, env);
  },
};
