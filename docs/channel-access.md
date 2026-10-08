# Existing channel access

An engagement administrator who can currently read a channel can change its
people and agents from **Manage channels → Manage access**. Choose active members
of that engagement, review the history-sharing notice, and select **Save channel
access**. Your own access stays selected. The channel keeps its existing internal
or client visibility; client guests remain excluded from internal channels.

Adding a member shares the channel's existing conversation history. It does not
grant access to private sessions, change their engagement role, enable a provider,
set a monetary allowance, or start work. Removing a member affects this channel;
their other channel memberships and the engagement membership remain intact.

Some agent assignment replies depend on restricted sources. An addition is
refused when those original sources cannot be safely authorized for the new
reader. Older replies identify an original work revision but do not retain its
complete immutable work graph. If that work has changed, create a separate
channel for the new audience instead of treating its current inputs as proof of
what the old reply used.

Changing channel access stops pending shared replies. Work depending on the
changed channel or its source audience can also be stopped for review, including
indirect inputs, retained execution context and delegated work. Restoring access
does not restart those executions or restore their revoked grants. Existing
unknown provider charges remain reserved. Review the current work and take a new
explicit human action before resuming it.

A lost response shows **Retry same change**. Closing and reopening channel
management in the same signed-in page retains the original request. Retrying
checks that exact command rather than applying the change twice. Reloading the
page or signing out clears memory-only recovery; inspect current access before
making a new change. If another administrator changed the channel while your
form was open, choose **Review current channel access**, inspect the current
selection, and make a new reviewed change.

If you lose access while a form is open, the panel hides its saved channel name,
description and member selection. It retains an unconfirmed command privately
and does not send it automatically. **Check channel access** performs a fresh
read. A still-current administrator role in the engagement does not grant access
to a channel from which that administrator was removed.

The API uses a revision-checked `PATCH /api/channels/:id/members` command with a
unique selection of 1–200 actor identifiers. Both channel membership and member
channel lists change in one engagement transaction. Current channel and human
administrator authority are checked again before a cached receipt can be read.
Guest and service restrictions apply to every selected member. No-op selections
retain the existing revision; real changes or stale ACL repairs advance it once.

[103 PostgreSQL cases](../artifacts/channel-access-postgres-verification.json)
pass across seven suites with no skips; all 143 measured backend/package files
stayed unchanged. [Two desktop/mobile browser journeys](../artifacts/channel-access-browser-verification.json)
pass with scoped axe checks, exact retry, revision conflicts, live source
revocation and a still-admin form remount. All 641 measured source files stayed
unchanged during the successful browser run. Selected captures were visually
reviewed. The first discovery attempt used an unavailable axe adapter and ran no
journeys; its diagnostic is retained before the corrected passing run.

A subsequent API-only follow-up makes READ COMMITTED explicit for invitation and
citation reads; its [31 PostgreSQL cases](../artifacts/current-read-isolation-verification.json)
are separate from these browser source snapshots. Final integrated candidate
checks and independent operator acceptance remain in the
[durable backlog](release-program.json).
