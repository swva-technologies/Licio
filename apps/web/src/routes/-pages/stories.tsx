// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Story detail (WS-C.1.1b). Type-safe `storyId` param (invalid UUIDs render an
// error state rather than fetching). Mounting the story marks it the active item
// for the signal processor; opening the source records a source-open
// (WS-C.4.2). The source itself opens on the publisher's site, in a new tab.
//
// The banner carries NAVIGATION ONLY — back at the inline-start, and
// symmetrically opposite it the two circular actions: story-scoped search
// (WS-T.7.3) and the governing room's governance modal (WS-U §24.6). The story
// TITLE is unbounded, so it leads the page body as the <h1>.
import { isSentinelTopicId, type StoryDetail } from '@licio/shared';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { usePageTitle } from '../../components/a11y/index.js';
import { CommentSection, CorrectionComposer, peekParked } from '../../components/comments/index.js';
import { DebateArenaModal } from '../../components/debate/DebateArenaModal.js';
import { LiveDebatesModal } from '../../components/debate/LiveDebatesModal.js';
import {
  useCloseDebate,
  useCloseDebateList,
  useOpenDebate,
} from '../../components/debate/open-debate.js';
import { StoryGovernanceControl } from '../../components/governance/StoryGovernanceControl.js';
import { ReportButton } from '../../components/safety/ReportSheet.js';
import { SearchButton } from '../../components/search/SearchButton/index.js';
import { AuthorVisibilityControl } from '../../components/story/AuthorVisibilityControl/index.js';
import {
  ContentWarningScreen,
  useContentWarning,
} from '../../components/story/ContentWarning/index.js';
import { DisputeBanner } from '../../components/story/DisputeBadge/index.js';
import { ShareStoryButton } from '../../components/story/ShareStoryButton/index.js';
import { StoryArticleCard } from '../../components/story/StoryArticleCard/index.js';
import { Button } from '../../components/ui/Button/index.js';
import { Dialog } from '../../components/ui/Dialog/index.js';
import { ErrorState } from '../../components/ui/ErrorState/index.js';
import { Icon } from '../../components/ui/Icon/index.js';
import { PageHeader, PageTitle } from '../../components/ui/PageHeader/index.js';
import { ReadingEstimate } from '../../components/ui/ReadingEstimate/index.js';
import { RelativeTime } from '../../components/ui/RelativeTime/index.js';
import { Tooltip } from '../../components/ui/Tooltip/index.js';
import { useGoBack } from '../../hooks/useGoBack.js';
import { useT } from '../../i18n/index.js';
import { cn } from '../../lib/cn.js';
import {
  useRoomQuery,
  useSavedStoriesQuery,
  useStoryQuery,
  useToggleSavedStoryMutation,
} from '../../lib/queries.js';
import { storySearchScopes } from '../../lib/search-api.js';
import { markTopicQuiet } from '../../offline/notification-meter.js';
import { isValidUuidParam } from '../../routing/guards.js';
import { getSignalProcessor } from '../../signals/runtime.js';
import { getTopicLoopTracker } from '../../signals/topic-loops.js';
import { PageScaffold } from './PageScaffold.js';
import { usePageFocus } from './usePageFocus.js';

/**
 * Toggle whether a story is saved for offline reading (WS-C.2.2a).
 *
 * Icon-only, like every control in the story's action row: the state rides
 * `aria-pressed` (the truth for assistive tech), the accessible NAME flips
 * between "Save for offline" and "Saved for offline", the tooltip shows that
 * name on hover/focus, and the glyph FILLS when saved — so the state is never
 * carried by colour alone, and never by the icon alone either.
 */
function SaveStoryButton({ story }: { story: StoryDetail }): React.ReactElement {
  const t = useT();
  const saved = useSavedStoriesQuery();
  const toggle = useToggleSavedStoryMutation();
  const isSaved = saved.data?.some((record) => record.storyId === story.story_id) ?? false;
  const label = isSaved
    ? t('story.saved', 'Saved for offline')
    : t('story.save', 'Save for offline');
  return (
    <Tooltip content={label}>
      <Button
        iconOnly
        variant="ghost"
        aria-label={label}
        aria-pressed={isSaved}
        disabled={toggle.isPending}
        onClick={() =>
          toggle.mutate(
            isSaved
              ? { action: 'unsave', storyId: story.story_id }
              : { action: 'save', storyId: story.story_id, story },
          )
        }
      >
        <Icon
          name="bookmark"
          className={cn('size-5', isSaved && 'fill-current text-primary-on-soft')}
        />
      </Button>
    </Tooltip>
  );
}

/** Raise a sourced correction against the STORY itself (WS-T story-root
 *  challenge) — opens the debate-arena modal on success. */
function StoryCorrectionButton({
  storyId,
  threadId,
}: {
  storyId: string;
  threadId: string;
}): React.ReactElement {
  const t = useT();
  // Open already when a correction written here is waiting after a sign-in.
  const [open, setOpen] = useState(
    () => peekParked({ threadId, contributionType: 'correction', targetId: null }) !== null,
  );
  const openDebate = useOpenDebate();
  const label = t('story.correct', 'Correct this story');
  return (
    <>
      {/* The bubble carries the VERB alone and hangs off the trigger's inline
          START: this is the first control in the row, so a centred bubble with
          the full label ran off the edge of a phone screen. The fuller name
          stays the accessible one — the visible word is contained in it, which
          is what WCAG 2.5.3 (Label in Name) asks for. */}
      <Tooltip content={t('story.correct.short', 'Correct')} placement="start">
        <Button
          iconOnly
          variant="ghost"
          aria-label={label}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Icon name="pencil" className="size-5" />
        </Button>
      </Tooltip>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('story.correct.title', 'Correct this story')}
      >
        <CorrectionComposer
          storyId={storyId}
          threadId={threadId}
          target={{ storyRoot: true }}
          onCancel={() => setOpen(false)}
          onOpened={(debateId) => {
            setOpen(false);
            openDebate(debateId);
          }}
        />
      </Dialog>
    </>
  );
}

/** Where and when the story was posted, and how long it takes to read: the line
 *  above the card, and the way into the room whose conversation this is. */
function StoryPlacement({ story }: { story: StoryDetail }): React.ReactElement | null {
  const t = useT();
  const parts: React.ReactElement[] = [];
  if (story.room_id !== undefined && story.room_name !== undefined) {
    parts.push(
      <Link
        key="room"
        to="/rooms/$roomId"
        params={{ roomId: story.room_id }}
        className="inline-flex min-h-6 items-center gap-1.5 font-medium text-primary-on-soft underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <Icon name="grid" className="size-4" aria-hidden />
        <span className="sr-only">{t('story.room', 'Room:')} </span>
        {story.room_name}
      </Link>,
    );
  }
  if (story.posted_at !== undefined) {
    parts.push(
      <span key="posted">
        <span className="sr-only">{t('story.posted', 'Posted')} </span>
        <RelativeTime iso={story.posted_at} ago />
      </span>,
    );
  }
  if (story.reading_minutes > 0) {
    parts.push(<ReadingEstimate key="reading" minutes={story.reading_minutes} />);
  }
  if (parts.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted">{parts}</p>
  );
}

function StoryDetailContent({ storyId }: { storyId: string }): React.ReactElement {
  const t = useT();
  const story = useStoryQuery(storyId);
  const warnings = useContentWarning(story.data);
  const onScreen = story.data !== undefined && warnings.length === 0;
  usePageTitle(onScreen ? story.data?.title : undefined);
  const openId = useRef(`source-${storyId}`);
  const navigate = useNavigate();
  // WS-T — two nested debate surfaces open over this page from search params:
  // `?debates` lists the story's live debates, `?debate=<id>` opens one arena
  // (the legacy arena route redirects here).  The arena WINS when both are
  // present, so the list is never a second dialog under it — and since closing
  // the arena clears only `?debate`, the reader lands back in the list.
  const debateSearch = useSearch({ from: '/stories/$storyId' });
  const debateParam = debateSearch.debate;
  const debateListOpen = debateSearch.debates === true && debateParam === undefined;
  const closeDebate = useCloseDebate();
  const closeDebateList = useCloseDebateList();
  // Return to wherever the story was opened from (front page, topic, room); a
  // cold-loaded deep link falls back (replacing) to the front page.
  const goBack = useGoBack(() => void navigate({ to: '/', replace: true }));

  // Mark this story the active item for dwell/return tracking while it is open.
  // Leaving captures its §22.1 aggregate on the "done attending" boundary; the
  // buffered batch is uploaded on the processor's interval, never eagerly per
  // navigation (WS-C.4.4: batched at intervals, not per interaction).
  // A story behind its warning is not being read, and may never be.
  useEffect(() => {
    if (!onScreen) return;
    const processor = getSignalProcessor();
    processor.setActiveStory(storyId);
    return () => {
      processor.setActiveStory(null);
    };
  }, [storyId, onScreen]);

  // PHI v0 (WS-H.6.1a/b, SPEC §11.6): record the TOPIC-CLUSTER visit in the
  // in-browser session sequence (topic ids + timing only — never the story id).
  // This feeds the CLIENT-SIDE topic-frequency dampener (the front page shows a
  // circled topic steadily less often, down to a floor — the quiet replacement
  // for the old interrupting prompt) and the quiet-notification policy below.
  const topicIds = onScreen ? story.data?.topic_ids : undefined;
  // The story's own TRUSTED primary topic — but never the UNCLASSIFIED sentinel
  // (an unclassified story has no real topic, so it must not contribute to the
  // circling signal, which would falsely read as "circling one topic").
  const primaryTopic =
    topicIds?.[0] !== undefined && !isSentinelTopicId(topicIds[0]) ? topicIds[0] : null;
  useEffect(() => {
    if (primaryTopic !== null) getTopicLoopTracker().recordVisit(primaryTopic);
  }, [primaryTopic]);
  // Quiet-notification policy (WS-H.6.1c): once a topic is being circled enough,
  // its pushes show silently for a while — never a buzz that reinforces the loop.
  useEffect(() => {
    if (primaryTopic !== null && getTopicLoopTracker().isCircling(primaryTopic)) {
      void markTopicQuiet(primaryTopic);
    }
  }, [primaryTopic]);

  // The source opens in another tab, so what ends the visit is the reader coming
  // BACK to this one. The time away decides whether the open counts (WS-C.4.1c);
  // nothing about the other site is seen or recorded.
  const recordSourceOpen = (): void => {
    getSignalProcessor().recordSourceOpen(openId.current, storyId);
  };
  useEffect(() => {
    const id = openId.current;
    const onReturn = (): void => {
      if (document.visibilityState === 'visible') getSignalProcessor().recordSourceClose(id);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, []);

  // Banner actions (WS-B.1.5): story-scoped search (WS-T.7.3 — the conversation
  // on THIS story) and the governing room's governance modal (WS-U §24.6), both
  // right-justified opposite the back button. Governance needs the home room, so
  // it appears only once the story payload names one (a legacy/orphan row has
  // none); search is available as soon as the id is valid.
  const homeRoomId = story.data?.room_id ?? null;
  // The home room, for the search menu's second step ("this conversation → this
  // room → all of Licio"). One small GET on a key ALREADY shared with the room
  // page, this page's governance control, and the comments page, so it is a
  // cache hit far more often than a request — and it is what lets the room step
  // carry the room's NAME rather than a generic label.
  const homeRoom = useRoomQuery(homeRoomId ?? '', homeRoomId !== null);
  const storyTitle = story.data?.title ?? t('story.title', 'Story');
  const searchScopes = storySearchScopes(
    { id: storyId, title: storyTitle },
    homeRoom.data === undefined ? null : { id: homeRoom.data.room_id, name: homeRoom.data.name },
  );

  return (
    <PageScaffold
      title={storyTitle}
      // Story titles are unbounded — the <h1> leads the page body and the banner
      // carries navigation only. The loaded page renders that <h1> INSIDE the
      // article card (the headline belongs to the thing it names), so the
      // scaffold keeps its own copy for the loading/error frames alone.
      titlePlacement="body"
      titleInContent
      onBack={goBack}
      actions={
        <>
          <SearchButton scopes={searchScopes} />
          {homeRoomId !== null ? (
            <StoryGovernanceControl roomId={homeRoomId} signInRedirect={`/stories/${storyId}`} />
          ) : null}
        </>
      }
      query={story}
    >
      {(data) =>
        warnings.length > 0 ? (
          <div className="flex flex-col gap-4">
            <PageTitle>{data.title}</PageTitle>
            <ContentWarningScreen storyId={storyId} warnings={warnings} onLeave={goBack} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <StoryPlacement story={data} />
            {/* The story itself is ONE card: headline, posture notice, media,
                summary — and, when it is a link, the whole card opens
                the source (so no wide "Read source" button is needed). */}
            <StoryArticleCard
              title={data.title}
              bodySummary={data.body_summary}
              {...(data.body !== undefined ? { body: data.body } : {})}
              source={data.source}
              {...(data.url ? { url: data.url, onOpenSource: recordSourceOpen } : {})}
              {...(data.media
                ? {
                    media: {
                      url: data.media.url,
                      kind: data.media.kind,
                      altText: data.media.alt_text,
                      captionsText: data.media.captions_text,
                      captionsUrl: data.media.captions_url,
                      posterUrl: data.media.poster_url,
                      width: data.media.width,
                      height: data.media.height,
                    },
                  }
                : {})}
              // WS-T — a prominent notice when a sourced correction has
              // challenged this story ("Challenged") or prevailed against it
              // ("Incorrect"); it belongs to the content, so it rides the card.
              notice={
                <DisputeBanner
                  status={data.dispute_status}
                  settled={data.dispute_settled ?? false}
                />
              }
            />
            {/* One row of ICON-ONLY actions under the card (each named for
                assistive tech and tooltipped on hover/focus): correct, save
                offline, share — then, pushed to the inline-end, the safety
                escalation, which is about the story rather than part of
                working with it (the comment header's report flag sits apart
                for the same reason). */}
            <div className="flex flex-wrap items-center gap-1">
              {/* WS-T — raise a sourced correction against the story (opens a debate). */}
              {data.thread_id ? (
                <StoryCorrectionButton storyId={data.story_id} threadId={data.thread_id} />
              ) : null}
              <SaveStoryButton story={data} />
              <ShareStoryButton
                iconOnly
                title={data.title}
                url={typeof window !== 'undefined' ? window.location.href : ''}
              />
              {/* WS-J.1.1 — report this story (the two-tap sheet). The margin
                  rides a wrapper, not the button: the icon-only control is
                  nested inside its tooltip's positioning span, so a class on
                  the button itself would never reach the row's flex line. */}
              <div className="ms-auto">
                <ReportButton
                  iconOnly
                  // Last control in the row: the bubble hangs off the trigger's
                  // inline END so it grows inward instead of past the edge.
                  tooltipPlacement="end"
                  label={t('report.story', 'Report this story')}
                  targetType="content"
                  targetId={data.story_id}
                  contentKind="story"
                />
              </div>
            </div>
            {/* WS-T.7 — the conversation now lives inline on the story page as a
                lightly nested comment section; /threads deep links remain only
                as backwards-compatible redirects/read shells. */}
            {data.thread_id ? (
              // Key by story id so all per-story comment state — the view control's
              // sort + reading-filter selection and the composer body — resets when
              // the reader navigates story→story (the route reuses this instance).
              // The POSTING lens is NOT per-story state: it is the reader's room
              // membership lens (WS-G.2.2), set on the room page.
              <CommentSection
                key={data.story_id}
                storyId={data.story_id}
                threadId={data.thread_id}
                {...(data.room_id ? { roomId: data.room_id } : {})}
              />
            ) : null}
            {/* WS-Q.5.4a — the author's visibility control (owner only). */}
            {data.is_owner ? (
              <AuthorVisibilityControl
                // KEYED, like `CommentSection` twelve lines above and for the same
                // reason: the route reuses this instance across story→story
                // navigation, so an unkeyed control carried one story's collision
                // report into another's.  The component now derives that away too,
                // but the key is what makes it structural rather than defensive.
                key={data.story_id}
                storyId={data.story_id}
                visibility={data.visibility ?? 'public'}
                {...(data.room_visibility ? { roomVisibility: data.room_visibility } : {})}
              />
            ) : null}
            {/* WS-H "Where interpretations differ" renders inside CommentSection,
                right after the composer (not here at the page bottom). */}
            {/* WS-T — the live-debates list (?debates) and, drilled into from
                it or straight from a comment, the arena (?debate=<id>). */}
            <LiveDebatesModal
              storyId={data.story_id}
              open={debateListOpen}
              onClose={closeDebateList}
            />
            <DebateArenaModal debateId={debateParam ?? null} onClose={closeDebate} />
          </div>
        )
      }
    </PageScaffold>
  );
}

export function StoryDetailPage(): React.ReactElement {
  const t = useT();
  const { storyId } = useParams({ from: '/stories/$storyId' });
  usePageFocus(t('story.title', 'Story'));

  if (!isValidUuidParam(storyId)) {
    return (
      <>
        <PageHeader title={t('story.title', 'Story')} />
        <div className="mx-auto w-full max-w-2xl p-4">
          <ErrorState
            title={t('story.invalid.title', 'This link is not valid')}
            description={t('story.invalid.description', 'The story address is malformed.')}
          />
        </div>
      </>
    );
  }
  return <StoryDetailContent storyId={storyId} />;
}
