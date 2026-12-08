forbid(principal, action, resource)
when { context.actor_tenant != context.resource_tenant };

forbid(principal, action == Action::"decide", resource)
when { context.actor_id == context.requester_id };

permit(principal, action == Action::"submit", resource)
when {
  context.actor_id == context.requester_id &&
  ["employee", "manager", "director"].contains(context.role)
};

permit(principal, action == Action::"read", resource)
when {
  context.actor_id == context.requester_id ||
  ["manager", "director"].contains(context.role)
};

permit(principal, action == Action::"decide", resource)
when {
  (context.role == "manager" && context.required_role == "manager") ||
  context.role == "director"
};
