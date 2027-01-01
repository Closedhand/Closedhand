// lib/source-names.js: the name people know each connection's items by, for
// every line that says where something came from ("a WhatsApp message in
// …", "Messages with Sam", "Contacts: Sam Reed"). One list, so each reader
// says the same; a source missing here is named by its tag.

const APP_NAMES = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  slack: "Slack",
  notion: "Notion",
  imessage: "Messages",
  mac_contacts: "Contacts",
  mac_reminders: "Reminders",
  mac_notes: "Notes",
};

module.exports = { APP_NAMES };
