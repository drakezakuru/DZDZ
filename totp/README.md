# totp

One secret in, one six-digit code out. Codes rotate every 30 seconds, the remaining time is printed next to the code.

Nothing is stored anywhere: the secret is read from an environment variable or typed into a hidden prompt.

## Linux / macOS

    TOTP_SECRET=EXAMPLE_TOTP_SECRET_BASE32 ./totp.sh

Or run it with no variable set and type the secret when asked.

## Any OS with python3

    TOTP_SECRET=EXAMPLE_TOTP_SECRET_BASE32 ./totp.py

## Windows

    set TOTP_SECRET=EXAMPLE_TOTP_SECRET_BASE32 && powershell -NoProfile -ExecutionPolicy Bypass -File totp.ps1

Or run `totp.ps1` and type the secret at the hidden prompt.

## Notes

The secret may contain spaces or lowercase letters, it is cleaned up automatically.
Keep the real secret in a password manager, not in shell history or a text file.

---

🔥 Telegram: [@antivibedrake](https://t.me/antivibedrake) · [@zakurulife](https://t.me/zakurulife)
