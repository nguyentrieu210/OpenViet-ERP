forbid(principal, action, resource)
when { context.actor_tenant != context.resource_tenant };

permit(principal, action, resource)
when {
  context.roles.contains("admin") &&
  ["read", "list", "report", "create_draft", "post", "reverse", "manage_accounts"].contains(context.action_name)
};

permit(principal, action, resource)
when {
  context.roles.contains("viewer") &&
  ["read", "list", "report"].contains(context.action_name)
};

permit(principal, action, resource)
when {
  context.roles.contains("editor") &&
  ["read", "list", "report", "create_draft"].contains(context.action_name)
};

permit(principal, action, resource)
when {
  context.roles.contains("approver") &&
  ["read", "list", "report", "post", "reverse"].contains(context.action_name)
};

