# Security

## Reporting a vulnerability

Please report a vulnerability privately, through GitHub's private vulnerability reporting: the
**Security** tab of this repository, then **Report a vulnerability**. Do not open a public issue
for it.

Say what you found, how to reproduce it, and which version of homeyform you used. You will get an
answer as soon as possible; this is a hobby project, so allow a few days.

## Keep your Homey's data private

Whether in a private report, an issue or a pull request:

- **Never paste an API key** (`HOMEY_TOKEN`) or a `!secret` value. If one has been posted, delete
  the key in the Homey app (_Settings → API keys_) and create a new one.
- **Never paste an unredacted export** or plan output. They hold your device, zone and Flow names,
  and can hold addresses, URLs and credentials typed into Flows. Reduce the problem to a small,
  invented example instead.
- Leave out IP addresses and host names.

## Supported versions

Only the latest minor version (`0.x`, the newest) receives fixes. Upgrade before you report.
