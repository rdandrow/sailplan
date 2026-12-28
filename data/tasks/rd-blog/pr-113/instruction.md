# Fix post image, save and home page cache bugs

**Featured image address** (creating and updating a post)

- `featured_image` must be an `http` or `https` URL of at most 255 characters. Reject
  anything else, such as `javascript:` addresses, bare file names, and the `/storage/...`
  path of another post's upload.
- One exception: when updating, a post may keep its own current uploaded path.
- `is_published` is now required when creating and when updating. A request without it is
  rejected before any image is touched.

**`BlogImageService`**

- Name uploads `/storage/blog-images/<ULID>_<slug of the original name>.<extension>`, for
  example `01JH..._test-image.jpg`. The ULID is 26 uppercase characters. Two uploads with
  the same name in the same millisecond must get different paths.
- The whole path must fit in 255 characters however long the original name is.
- Take the extension from the file's content, not its name: a GIF called `page.html` is
  stored as `..._page.gif`.
- Keep storing with the uploaded file's `storeAs`. If it returns `false`, throw a
  `RuntimeException` whose message contains `could not be stored`.
- When replacing an image, a failed upload must leave the current image in place.

**Home page cache** (`CachesBlogData`, read through `BlogPostService::getLandingPageData()`
and `getRecentPosts()`)

- A scheduled post must appear in the cached lists (recent, featured, tags, authors) as
  soon as its publish time arrives, not up to an hour later. A read right after that time
  returns it, with no scheduled job or other trigger in between, and the same holds for
  the next scheduled post.
- With nothing scheduled sooner, values are still cached for the full hour. Unpublished
  drafts don't shorten it. A cache hit must not query `blog_posts`.
- Keep reading and storing these values with the cache's own `remember()`, on the tagged
  cache where tags are supported. Its expiry can be any kind that `remember()` accepts. If
  it throws, the value is still built and the same warning is logged, with that exception.

**Create page** (`Admin/BlogPosts/Create.vue`)

- When an auto-saved draft is found, auto-save must not overwrite it until the user has
  restored or dismissed it. After that, auto-save runs as usual.
- Keep the auto-saved draft until the post is really saved. Use the `onSuccess` callback,
  and clear the draft and stop auto-save only if the page it receives has the component
  `Admin/BlogPosts/Show`: a lost session redirects to `auth/Login`, which also counts as a
  success. After a rejected save, auto-save keeps running.

**Edit page** (`Admin/BlogPosts/Edit.vue`)

- Clear the auto-saved draft under the same condition as on the create page.
- Saving with a new image still goes through `router.post`. Field errors from it aren't
  shown: pass them to the form with `form.setError(errors)` so they appear.
- Switching from "file" back to "URL" drops the chosen file
  (`form.featured_image_file` becomes `null`).
- The box `#featured_image_url` shows what is being typed even before it is a full URL.
  It stays empty whenever the form's `featured_image` is a `/storage/...` path.

**Existing tests**

Some check behavior that this changes, or use mocks and data that lack something it needs,
and will fail once it's done. Leave those, and don't change the app's code to make them pass.
Any other test that starts failing is a real problem to fix.
