// Tools that only look things up and change nothing. The chat runs several
// at once in one model turn and gives each a time limit (lib/engine.js);
// Pulse may use only these (lib/pulse-tools.js).
const READ_ONLY_TOOLS = new Set(["get_dashboard_overview", "how_closedhand_works", "web_search", "web_fetch", "currency_convert", "weather_lookup", "search_cache", "semantic_search", "search_calendar", "waiting_on_you", "list_flights", "list_bookings", "drive_search", "drive_list_recent", "onedrive_search", "onedrive_list_recent", "maps_search_places", "maps_directions", "maps_geocode", "air_quality", "tfl_line_status", "tfl_journey", "tfl_departures", "list_attachments", "get_facts", "list_schedules", "list_connections", "project_get", "automation_list", "agent_status", "sandbox_status", "sandbox_file_list", "dataset_list", "dataset_query", "caldav_list_events", "bank_accounts", "bank_transactions", "get_tool_details", "api_endpoints"]);

module.exports = { READ_ONLY_TOOLS };
