package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

// JWTSecret is the JWT secret key, will be dynamically set from config
var JWTSecret []byte

// BlacklistStore is the interface for persistent token blacklist storage
type BlacklistStore interface {
	// AddBlacklistedToken adds a token hash to the blacklist with expiration
	AddBlacklistedToken(tokenHash string, expiresAt time.Time) error
	// IsTokenBlacklisted checks if a token hash is in the blacklist
	IsTokenBlacklisted(tokenHash string) (bool, error)
	// CleanExpiredTokens removes expired entries from the blacklist
	CleanExpiredTokens() error
}

// tokenBlacklist for logged out tokens (memory + optional persistent store)
var tokenBlacklist = struct {
	sync.RWMutex
	items map[string]time.Time
}{items: make(map[string]time.Time)}

// persistentStore is the optional database-backed blacklist storage
var persistentStore BlacklistStore

// maxBlacklistEntries is the maximum capacity threshold for blacklist
const maxBlacklistEntries = 100_000

// SetJWTSecret sets the JWT secret key
func SetJWTSecret(secret string) {
	JWTSecret = []byte(secret)
}

// SetBlacklistStore sets the optional persistent blacklist store
func SetBlacklistStore(store BlacklistStore) {
	persistentStore = store
}

// hashToken creates a SHA-256 hash of the token for storage
// This ensures we never store the raw token, even in the database
func hashToken(token string) string {
	hash := sha256.Sum256([]byte(token))
	return hex.EncodeToString(hash[:])
}

// BlacklistToken adds token to blacklist until expiration
func BlacklistToken(token string, exp time.Time) {
	tokenHash := hashToken(token)

	tokenBlacklist.Lock()
	tokenBlacklist.items[tokenHash] = exp
	tokenBlacklist.Unlock()

	// Persist to database if store is available
	if persistentStore != nil {
		if err := persistentStore.AddBlacklistedToken(tokenHash, exp); err != nil {
			log.Printf("auth: failed to persist blacklisted token: %v", err)
		}
	}

	// If exceeds capacity threshold, perform expired cleanup; if still over limit, log warning
	tokenBlacklist.Lock()
	if len(tokenBlacklist.items) > maxBlacklistEntries {
		now := time.Now()
		for t, e := range tokenBlacklist.items {
			if now.After(e) {
				delete(tokenBlacklist.items, t)
			}
		}
		if len(tokenBlacklist.items) > maxBlacklistEntries {
			log.Printf("auth: token blacklist size (%d) exceeds limit (%d) after sweep; consider reducing JWT TTL or using a shared persistent store",
				len(tokenBlacklist.items), maxBlacklistEntries)
		}
	}
	tokenBlacklist.Unlock()
}

// IsTokenBlacklisted checks if token is in blacklist (auto cleanup on expiration)
func IsTokenBlacklisted(token string) bool {
	tokenHash := hashToken(token)

	// Check memory cache first (fast path)
	tokenBlacklist.Lock()
	if exp, ok := tokenBlacklist.items[tokenHash]; ok {
		if time.Now().After(exp) {
			delete(tokenBlacklist.items, tokenHash)
			tokenBlacklist.Unlock()
			return false
		}
		tokenBlacklist.Unlock()
		return true
	}
	tokenBlacklist.Unlock()

	// Check persistent store (slow path)
	if persistentStore != nil {
		blacklisted, err := persistentStore.IsTokenBlacklisted(tokenHash)
		if err != nil {
			log.Printf("auth: failed to check persistent blacklist: %v", err)
			return false
		}
		if blacklisted {
			// Cache in memory for faster subsequent checks
			tokenBlacklist.Lock()
			tokenBlacklist.items[tokenHash] = time.Now().Add(24 * time.Hour) // Default TTL
			tokenBlacklist.Unlock()
			return true
		}
	}

	return false
}

// Claims represents JWT claims
type Claims struct {
	UserID string `json:"user_id"`
	Email  string `json:"email"`
	jwt.RegisteredClaims
}

// HashPassword hashes the password
func HashPassword(password string) (string, error) {
	bytes, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(bytes), err
}

// CheckPassword verifies the password
func CheckPassword(password, hash string) bool {
	err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(password))
	return err == nil
}

// GenerateJWT generates JWT token
func GenerateJWT(userID, email string) (string, error) {
	claims := Claims{
		UserID: userID,
		Email:  email,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(24 * time.Hour)), // Expires in 24 hours
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			NotBefore: jwt.NewNumericDate(time.Now()),
			Issuer:    "nofxAI",
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(JWTSecret)
}

// ValidateJWT validates JWT token
func ValidateJWT(tokenString string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", token.Header["alg"])
		}
		return JWTSecret, nil
	})

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}

	return nil, fmt.Errorf("invalid token")
}