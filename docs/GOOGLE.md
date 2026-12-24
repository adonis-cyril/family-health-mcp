# Set up Google Cloud

You create a small private app in Google Cloud. It lets the server read Google Health data after each person agrees. It costs nothing and needs no billing account.

Any Google account can own the project. It does not have to be one of the people whose data is read. Each separate server needs its own project. Stay in the same project for every step: the project name is at the top of the console.

## 1. Create a project and turn on the API

In the browser: [create a project](https://console.cloud.google.com/projectcreate), then open the [Google Health API page](https://console.cloud.google.com/apis/library/health.googleapis.com) and press **Enable**.

Or, if `gcloud` is installed and signed in:

```bash
gcloud projects create <a-unique-project-id> --name="Family Health"
gcloud services enable health.googleapis.com --project <a-unique-project-id>
```

The rest needs the browser. Google has no command for it.

## 2. Describe the app

Open the [Google Auth Platform](https://console.cloud.google.com/auth/overview) and press **Get started**.

- **App name:** something the family will recognise, such as "Family Health". Do not use "Google" or "Fitbit" in the name.
- **Support email** and **contact email:** the owner's own.
- **Audience:** **External**. Internal allows only Workspace accounts, and Google Health does not support those.

## 3. Choose the permissions

Open [Data Access](https://console.cloud.google.com/auth/scopes), press **Add or remove scopes**, and paste these into the box for adding scopes manually. Then press **Add to table**, **Update** and **Save**.

```
https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly
https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly
https://www.googleapis.com/auth/googlehealth.sleep.readonly
https://www.googleapis.com/auth/googlehealth.nutrition.readonly
https://www.googleapis.com/auth/googlehealth.irn.readonly
https://www.googleapis.com/auth/googlehealth.profile.readonly
https://www.googleapis.com/auth/googlehealth.settings.readonly
```

All of them are read-only. `irn` is irregular heart rhythm notifications.

## 4. Publish it

Open [Audience](https://console.cloud.google.com/auth/audience), press **Publish app**, and confirm. The status must say **In production**.

| | Testing | In production, not verified |
| --- | --- | --- |
| Who can connect | Only accounts you list as test users | Anyone you send a link to |
| How long it lasts | **7 days**, then everyone must connect again | Until they remove it, or it is unused for about 6 months |
| Limit | 100 test users | 100 people over the life of the project |
| Warning screen | Yes | Yes, once per person |

Google may say that the app needs verification. You do not need to submit anything: Google [does not require it](https://support.google.com/cloud/answer/13464323) for a limited audience of fewer than 100 users. "In production" does not make anything public by itself. A person still needs a private link from your server, and your server still needs the access code.

**Test users** are only for Testing. In production, [any Google account can agree](https://support.google.com/cloud/answer/15549945), so leave the list empty. Google's own [Health API guide](https://developers.google.com/health/setup) describes the Testing way, because it is written for developers who are still trying things out.

## 5. Create the client

Open [Clients](https://console.cloud.google.com/auth/clients) and press **Create client**.

- **Application type:** **Web application**. Not Desktop.
- **Authorized redirect URIs:** `<server address>/google/callback`. The server's home page shows this exact text as `google_redirect_uri`.
- Leave "Authorized JavaScript origins" empty.

Press **Create**, then **Download JSON** in the window that opens. **Google shows the client secret only this once.** If you miss it, open the client and add a new secret.

## 6. Where the client secret goes

The secret is the password of your app. It belongs in one place, which is the server's encrypted secrets.

```bash
npm run setup -- secrets "<path to the downloaded JSON>" <server address>
npm run setup -- check <server address>
```

After all checks pass, delete the downloaded file. Do not paste the secret into a chat, a screenshot or a repository. If it ever leaks, add a new secret to the client, download it, run the command again, and delete the old secret. Keep the same client ID. Changing the client ID requires reconnecting each person.

## Personal mode, if it will only ever be you

Google also has a [Personal mode](https://support.google.com/cloud/answer/15544987) for apps used by one account. It has no warning screen, no publishing step and no 7-day limit. Two things to know: only the Google account that created the app can connect, and it can never be changed to External. You would have to start again to add a relative. This project was built and tested with External, so choose that unless you are sure.
