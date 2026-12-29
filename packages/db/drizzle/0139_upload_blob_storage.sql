-- Read a part of an uploaded file without reading all of it (WS-Q.2.3e).
--
-- By default Postgres may compress a large value, and then every slice of it starts
-- by unpacking the whole.  Kept uncompressed, a slice reads only its own chunks.
-- Images and video are compressed already, so this costs no space worth having.
--
-- This applies to values written from now on.  One stored before stays readable; if
-- it was compressed, a slice of it costs what it did.
ALTER TABLE "upload_blobs" ALTER COLUMN "bytes" SET STORAGE EXTERNAL;
