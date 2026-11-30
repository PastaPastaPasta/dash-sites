/* X11 of one input, as Dash Core hashes block headers: blake, bmw, groestl, skein, jh, keccak,
 * luffa, cubehash, shavite, simd and echo, each 512-bit over the previous output; the first 32
 * bytes of the last are the hash. Built with no libc, so the few memory functions are here. */
#include <stddef.h>
#include "crypto/sph_blake.h"
#include "crypto/sph_bmw.h"
#include "crypto/sph_groestl.h"
#include "crypto/sph_jh.h"
#include "crypto/sph_keccak.h"
#include "crypto/sph_skein.h"
#include "crypto/sph_luffa.h"
#include "crypto/sph_cubehash.h"
#include "crypto/sph_shavite.h"
#include "crypto/sph_simd.h"
#include "crypto/sph_echo.h"

void *memcpy(void *d, const void *s, size_t n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }
void *memset(void *d, int c, size_t n) { unsigned char *a = d; while (n--) *a++ = (unsigned char)c; return d; }
void *memmove(void *d, const void *s, size_t n) {
  unsigned char *a = d; const unsigned char *b = s;
  if (a < b) while (n--) *a++ = *b++; else { a += n; b += n; while (n--) *--a = *--b; }
  return d;
}

/* Input and output buffers the caller writes and reads through the module's memory. */
static unsigned char input[4096];
static unsigned char output[32];
unsigned char *x11_input(void) { return input; }
unsigned char *x11_output(void) { return output; }

void x11(unsigned int length) {
  unsigned char a[64], b[64];
  sph_blake512_context blake; sph_bmw512_context bmw; sph_groestl512_context groestl; sph_jh512_context jh;
  sph_keccak512_context keccak; sph_skein512_context skein; sph_luffa512_context luffa; sph_cubehash512_context cubehash;
  sph_shavite512_context shavite; sph_simd512_context simd; sph_echo512_context echo;
  if (length > sizeof input) length = sizeof input;
  sph_blake512_init(&blake); sph_blake512(&blake, input, length); sph_blake512_close(&blake, a);
  sph_bmw512_init(&bmw); sph_bmw512(&bmw, a, 64); sph_bmw512_close(&bmw, b);
  sph_groestl512_init(&groestl); sph_groestl512(&groestl, b, 64); sph_groestl512_close(&groestl, a);
  sph_skein512_init(&skein); sph_skein512(&skein, a, 64); sph_skein512_close(&skein, b);
  sph_jh512_init(&jh); sph_jh512(&jh, b, 64); sph_jh512_close(&jh, a);
  sph_keccak512_init(&keccak); sph_keccak512(&keccak, a, 64); sph_keccak512_close(&keccak, b);
  sph_luffa512_init(&luffa); sph_luffa512(&luffa, b, 64); sph_luffa512_close(&luffa, a);
  sph_cubehash512_init(&cubehash); sph_cubehash512(&cubehash, a, 64); sph_cubehash512_close(&cubehash, b);
  sph_shavite512_init(&shavite); sph_shavite512(&shavite, b, 64); sph_shavite512_close(&shavite, a);
  sph_simd512_init(&simd); sph_simd512(&simd, a, 64); sph_simd512_close(&simd, b);
  sph_echo512_init(&echo); sph_echo512(&echo, b, 64); sph_echo512_close(&echo, a);
  memcpy(output, a, 32);
}
