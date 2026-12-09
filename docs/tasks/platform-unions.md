step 3 of the author-walkthrough shows how value-bearing unions are disallowed at the platform boundary currently.
I'd like to make it work.
The generated glue code should expose 'union constructor functions' that produce the appropriate values, given the data for a given union case.

the docs/platform-author-guide.md also describes how the tea-ui platform has to do some contortions due to the 'derive schema' and platform boundary limitations.
1. a recursive type should be allowed across the platform boundary
2. derive schema should support lists, payload unions, recursion

the current setup renders the tea-ui example hopelessly unperformant.
