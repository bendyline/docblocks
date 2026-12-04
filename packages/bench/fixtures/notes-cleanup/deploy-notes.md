# Deploy notes

Um, the deploy failed again because the the cache key was wrong. I think I think it's the hash of the lockfile, uh, not the package file.

See [the runbook](https://example.com/runbook) for the uh rollback steps.

```sh
npm run deploy -- --force
```

So, uh, next time we should check the cache before before merging, and Priya said she'd add a CI step for it by Thursday.
