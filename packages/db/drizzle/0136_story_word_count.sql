-- How long a story is, so that "N min read" describes the story (SPEC §6.3).
--
-- The estimate was computed from the stored excerpt, which is at most a few
-- hundred characters, so every story claimed one minute.  An article's text is
-- read in memory when the link is fetched and then discarded (WS-F.1.4f), so the
-- count has to be taken there.  It is a number and holds none of the text.
--
-- NULL means nobody knows: a link that could not be fetched or whose page has no
-- recognisable article, an image, a video, and every link from before this
-- migration.  Such a story shows no estimate.
ALTER TABLE "stories" ADD COLUMN IF NOT EXISTS "word_count" integer;
--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_word_count_ck"
  CHECK ("word_count" IS NULL OR "word_count" > 0);
--> statement-breakpoint
-- A text post keeps its whole body, so its count can be taken now.
UPDATE "stories"
   SET "word_count" = array_length(
         regexp_split_to_array(btrim("submission_metadata"->>'body', E' \t\r\n'), E'\\s+'), 1)
 WHERE "submission_type" = 'original_brief'
   AND btrim(coalesce("submission_metadata"->>'body', ''), E' \t\r\n') <> '';
