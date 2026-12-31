Optionally you can pass this module a set of configs:

- `exceptions` *[Object]*: A set of params that can be used to prevent validation in certain scenarios:
  - `routes` *[Array or String]*: Routes to exclude from validation, written the way they are declared in your app, e.g. `/users/:id`. If a route is on a router, include the path the router is mounted on. Supports wildcards: `/blog/*` excludes the routes directly under `/blog`, and `/blog/**` excludes all the routes under it. Default: `[]`.
  - `header` *[String]*: A custom header that when set on the request or the response will disable the validator on a per request basis. Default: `'Partial'`.
  - `modelValue` *[String]*: An entry in your data model passed along with a `res.render` that when set will disable validation on the rendered HTML. Default: `'_disableValidator'`.

- `validatorConfig` *[Object]*: [html-validate configuration](https://html-validate.org/usage/#configuration) that determines what errors the validator looks for. The full list of available validator rules can be found [here](https://html-validate.org/rules/). This configuration can also be set by a `.htmlValidate.json` file placed in your app root directory.

Default for `validatorConfig`:

```json
{
  "extends": ["html-validate:standard"]
}
```

You may also want to override the version of [html-validate](https://www.npmjs.com/package/html-validate) this module ships with by default, since that module has had a history of updating faster than this one does at times. To do so, set this in your app's `package.json`:

```json
"overrides": {
  "html-validate": "x.y.z"
}
```

Where `x.y.z` is your desired version. After doing so, delete your `node_modules` folder and `package-lock.json` then run `npm i` to install the override.
