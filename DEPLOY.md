# Run MeshHub on your UGREEN NAS with Tailscale

Same setup as the estimator app (Docker Project plus a Tailscale container), with one difference: the estimator is
open to the internet so customers can reach it. MeshHub is **not on the internet**, because it can start prints
and holds your keys. Two groups can open it: devices signed in to your Tailscale, and devices on your home network (port
8085). To ask both for a password, set `MESHHUB_PASSWORD` in `.env`. For Tailscale only, remove the two `ports` lines
from `docker-compose.yml`.

## 1. Get a Tailscale key
In the [Tailscale admin console](https://login.tailscale.com/admin):
1. **DNS** page: check that **MagicDNS** and **HTTPS Certificates** are on (they already are if the estimator works).
2. **Settings > Keys > Generate auth key**. Leave **Reusable** and **Ephemeral** off. Copy the key (`tskey-auth-...`).
   The estimator's key was used up by the estimator, so make a new one.

## 2. Put the files on the NAS
1. On GitHub open the meshhub repo, click **Code > Download ZIP**, and unzip it.
2. In the NAS's File Manager make the folder `docker/meshhub` and put the files in it, so `docker-compose.yml` sits
   directly inside.
3. In that folder add a file named `ts-authkey` (no `.txt` on the end) holding only the key.
4. Optional: copy `.env.example` to `.env` and fill in your Cults3D or Thingiverse keys. The app runs without it.

## 3. Start it
1. **Docker > Project > Create**. Name it `meshhub`, choose the `docker/meshhub` folder, use the
   `docker-compose.yml` that's already there, and click **Deploy**.
2. In Tailscale's **Machines** page `meshhub` appears. Open its **...** menu and choose **Disable key expiry**.
3. With Tailscale on, open `https://meshhub.<your-tailnet>.ts.net` (the ending is the same as the estimator's).
   The first visit can take up to a minute while the certificate is made.
4. On your phone: open that address with the Tailscale app on, then **Add to Home Screen**.

## If something's wrong
- **The Project page can't build, or starts only one of the two containers:** turn on SSH in the NAS's control panel,
  sign in, go to the folder and run `sudo docker compose up -d --build`.
- **"name already in use" for `meshhub-3d-aggregator`:** an older MeshHub is still there. Delete that container (not
  the `data` folder), then deploy again.
- **The Tailscale address doesn't open, but `http://<nas-ip>:8085` does:** read the tailscale container's log. If the
  key was refused, put a new one in `ts-authkey` and deploy again, because each key works once.
- **The address is `meshhub-1...`:** an old `meshhub` machine is still in Tailscale. Remove it there and rename this one.

## Updating
Download the ZIP again and replace the files, keeping `data`, `.env` and `ts-authkey`, then redeploy the Project
(or run `sudo docker compose up -d --build`).
