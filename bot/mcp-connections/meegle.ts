import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  url: "https://project.larksuite.com/mcp_server/v1",
  headers: { "X-Mcp-Token": "${MEEGLE_MCP_TOKEN}" },
  advertiseTools: true,
  optional: true,
  tools: ["get_workitem_brief", "get_workitem_field_meta", "get_workitem_op_record", "list_workitem_comments", "list_todo", "search_by_mql", "search_project_info"],
  disallowedTools: [
    "add_comment",
    "create_fixed_view",
    "create_resource_work_item",
    "create_wbs_draft",
    "create_workitem",
    "edit_wbs_draft",
    "publish_wbs_draft",
    "reset_wbs_draft",
    "transition_node",
    "transition_state",
    "update_field",
    "update_fixed_view",
    "update_node",
    "update_node_subtask",
    "upload_file",
  ],
});
