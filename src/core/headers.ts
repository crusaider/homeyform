// The comment export writes at the top of each file it owns but the Flows and scripts. Comments
// are not kept: the export owns its files, and one written by hand is gone at the next export.
export const HEADERS: Readonly<Record<string, string>> = {
  'zones.yml':
    'Zones, as a tree: name, icon (the my.homey.app icon name), children.\nWritten by `homeyform export` (homeyform\'s README, "zones.yml").',
  'devices.yml':
    'Virtual devices and device groups only -- they are configuration. A group is\n`group: { class, members }`, its members by name in the group\'s zone. Paired hardware is not\nmanaged here; export lists it in devices.lock.yml.\nWritten by `homeyform export` (homeyform\'s README, "devices.yml").',
  'devices.lock.yml':
    'Every device on the Homey: zone path + name -> id, class, driver. Written by `homeyform export`;\nthe files refer to devices by zone and name, this is the map to their ids.',
  'variables.yml':
    'Logic variables: name, type, initial value (or !secret NAME). The value is runtime state:\nexport keeps an existing `initial` unless run with --values (homeyform\'s README, "variables.yml").',
  'flows.lock.yml':
    "Per Flow file: the Flow's id on the Homey, and for an Advanced Flow its sticky card keys -- card\nkey -> the card's uuid on the Homey, and `next`, the first key never used. Written by\n`homeyform export` (homeyform's README, \"Lock files\"); apply reuses these uuids for existing\ncards and records new cards' and new Flows' ids. Retired keys are not reused.",
  'alarms.yml':
    'Alarms: name, time, weekdays; `enabled` is runtime and left alone.\nWritten by `homeyform export`.',
};
