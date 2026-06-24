package store

import (
	"time"

	"gorm.io/gorm"
)

// BlacklistedToken represents a blacklisted JWT token hash in the database
type BlacklistedToken struct {
	TokenHash string    `gorm:"primaryKey;column:token_hash;type:varchar(64)"`
	ExpiresAt time.Time `gorm:"column:expires_at;not null;index"`
	CreatedAt time.Time `gorm:"column:created_at;autoCreateTime"`
}

func (BlacklistedToken) TableName() string { return "token_blacklist" }

// TokenBlacklistStoreImpl implements auth.BlacklistStore using GORM
type TokenBlacklistStoreImpl struct {
	db *gorm.DB
}

// initTables creates the token_blacklist table
func (s *TokenBlacklistStoreImpl) initTables() error {
	return s.db.AutoMigrate(&BlacklistedToken{})
}

// AddBlacklistedToken adds a token hash to the blacklist with expiration
func (s *TokenBlacklistStoreImpl) AddBlacklistedToken(tokenHash string, expiresAt time.Time) error {
	return s.db.Create(&BlacklistedToken{
		TokenHash: tokenHash,
		ExpiresAt: expiresAt,
	}).Error
}

// IsTokenBlacklisted checks if a token hash is in the blacklist
func (s *TokenBlacklistStoreImpl) IsTokenBlacklisted(tokenHash string) (bool, error) {
	var count int64
	err := s.db.Model(&BlacklistedToken{}).
		Where("token_hash = ? AND expires_at > ?", tokenHash, time.Now()).
		Count(&count).Error
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// CleanExpiredTokens removes expired entries from the blacklist
func (s *TokenBlacklistStoreImpl) CleanExpiredTokens() error {
	return s.db.Where("expires_at <= ?", time.Now()).Delete(&BlacklistedToken{}).Error
}