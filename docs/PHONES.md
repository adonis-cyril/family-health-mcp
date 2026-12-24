# Get phone and watch data into Google Health

The server reads from one place: the person's Google Health account. Phones and watches put their data there through the **Google Health** app (it used to be the Fitbit app).

Everyone needs the Google Health app and a personal Google account of an adult. A Fitbit or Pixel Watch syncs directly. Everything else comes in through Apple Health or Health Connect.

## iPhone and Apple Watch

Needs iOS 16.4 or newer.

1. Install **Google Health** from the App Store and sign in with the Google account you will connect.
2. At the top left tap **Connections**, then **Apps & services**.
3. Under "Add connections" tap **Apple Health**, then **Get started**, then **Agree**.
4. Tap **Turn All Categories On**, or choose what to share, then **Allow**, then **Done**.

Google currently imports about the last three months of Apple Health history. Older data stays on the phone. ([Google's page](https://support.google.com/googlehealth/answer/17037331))

## Samsung phones and Galaxy Watch

Samsung Health does not talk to Google Health directly. Android's **Health Connect** sits between them, so there are two switches.

1. Open **Samsung Health**, go to **Settings**, then **Health Connect**, and allow the data you want to share. If Samsung Health shows a setting for consent to process health and wellness data, that must be on too.
2. Do the steps for "Other Android phones" below.

Samsung keeps some of its own numbers, such as Stress and Energy Score, inside Samsung Health.

## Other Android phones

Needs [Android 14 or newer](https://support.google.com/product-documentation/answer/14226283). This also covers apps like Oura, Garmin or Strava when they can write to Health Connect.

1. Install **Google Health** from the Play Store and sign in with the Google account you will connect.
2. At the top left tap **Connections**, then **Partner apps**.
3. Under "Add connections" tap **Sync your favorite health apps**, then **Set up**, then **Accept**.
4. Choose the data, tap **Continue**, and choose **Allow all** or what you want to share.
5. When asked about additional access, allow **historic data** and **background** access.
6. In the watch or fitness app's own settings, turn on Health Connect too. Otherwise there is nothing to pass on.

([Google's page](https://support.google.com/googlehealth/answer/14506680))

## How fresh is the data?

It is not live. A wearable usually syncs about every 15 minutes while the phone is near. Apple Health and Health Connect usually pass data on every 15 to 60 minutes, and later when the phone is locked, offline or low on battery. Opening the Google Health app and pulling down on the **Today** tab forces a sync.

## Nothing shows up

1. Look in the Google Health app first. If the data is not there, the server cannot see it either. Fix the phone.
2. Check that the app is signed in to the same Google account that `health_people` shows.
3. On Android, open **Connections → Partner apps → Manage Health Connect**. It shows the last sync. On iPhone, open **Apple Health → Sharing → Apps → Google Health** and check the switches.
4. A "NEW" badge on the connection means a new kind of data is waiting for permission.
5. If some types work and others do not, look at `missing_permissions` in `health_people`. If a permission was omitted by mistake, make a fresh link for the same name and grant it.
6. If the numbers look double, use `health_daily`, or `health_points` with `view=reconcile`. They merge the phone and the watch. `view=list` does not.
